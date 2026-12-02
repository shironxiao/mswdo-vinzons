import XLSX from 'xlsx-js-style';
import { supabase } from './supabase.js';

const PAGE_SIZE = 500;
const HOUSEHOLD_ID_BATCH_SIZE = 100;
const HOUSEHOLD_ROSTER_SELECT = `
  id,
  household_code,
  head_name,
  head_age,
  head_occupation,
  barangay,
  purok,
  evacuee_status,
  vulnerabilities,
  center_id,
  room_id,
  created_at,
  profile:household_profiles (
    monthly_income,
    gov_assistance_availed,
    has_received_government_assistance,
    government_assistance_year,
    has_received_relief_assistance,
    other_income_source,
    flood_depth_level,
    characteristics_remarks
  ),
  members:household_members (
    id,
    full_name,
    age,
    age_value,
    age_unit,
    sex,
    category,
    relationship_to_head,
    occupation,
    is_household_head,
    vulnerabilities,
    profile:household_member_profiles (
      monthly_income,
      gov_assistance_availed,
      has_received_government_assistance,
      government_assistance_year,
      has_received_relief_assistance,
      other_income_source,
      flood_depth_level,
      characteristics_remarks
    )
  )
`;

const MASTERLIST_HEADERS = [
  'Household Number',
  'Purok',
  'Barangay',
  'Name of Household Head',
  "Name/s of Household member/s",
  'Age',
  'Occupation',
  'Person with Disability',
  'Senior Citizen',
  'Single Parent',
  'Household Income per Family (Monthly)',
  'Other Source of Income',
  'Government Assistance Availed',
  'Year Acquired',
  'Flood',
  'Relief Assistance Received',
  'Housing Characteristics / Remarks',
];

const MASTERLIST_HEADER_COLORS = [
  'AFCBA4', 'E5B9B6', 'B5CED0', 'F3C89A',
  'A4C3CC', 'E4B8B1', 'AFCBA4', 'F4C891',
  'E79B9B', 'F4D4B5', 'E7BFC0', 'F5D8B4',
  'B5CED0', 'F3C78D', 'E7A1A2', 'F1D796',
  'DABBBB',
];

const THIN_BORDER = {
  top: { style: 'thin', color: { rgb: 'CBD5E1' } },
  bottom: { style: 'thin', color: { rgb: 'CBD5E1' } },
  left: { style: 'thin', color: { rgb: 'CBD5E1' } },
  right: { style: 'thin', color: { rgb: 'CBD5E1' } },
};

async function fetchPagedRows(createQuery) {
  const rows = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const { data, error } = await createQuery().range(offset, offset + PAGE_SIZE - 1);
    if (error) throw error;

    const batch = data || [];
    rows.push(...batch);
    if (batch.length < PAGE_SIZE) return rows;
  }
}

async function fetchHouseholdsByIds(householdIds) {
  const households = [];
  for (let offset = 0; offset < householdIds.length; offset += HOUSEHOLD_ID_BATCH_SIZE) {
    const ids = householdIds.slice(offset, offset + HOUSEHOLD_ID_BATCH_SIZE);
    const { data, error } = await supabase
      .from('households')
      .select(HOUSEHOLD_ROSTER_SELECT)
      .in('id', ids);
    if (error) throw error;
    households.push(...(data || []));
  }
  return households;
}

async function fetchLatestOperationStatuses(householdIds, eventStartedAt) {
  if (!eventStartedAt || !householdIds.length) return new Map();

  const statuses = new Map();
  for (let offset = 0; offset < householdIds.length; offset += HOUSEHOLD_ID_BATCH_SIZE) {
    const ids = householdIds.slice(offset, offset + HOUSEHOLD_ID_BATCH_SIZE);
    const rows = await fetchPagedRows(() => supabase
      .from('monitoring_logs')
      .select('household_id, household_status, created_at')
      .in('household_id', ids)
      .gte('created_at', eventStartedAt)
      .order('created_at', { ascending: false }));
    rows.forEach((row) => {
      if (!statuses.has(row.household_id)) {
        statuses.set(row.household_id, row.household_status);
      }
    });
  }
  return statuses;
}

async function fetchCurrentOperationData(event) {
  if (!event?.id || event.id === 'default-active-event' || event.status !== 'Active') {
    throw new Error('Select a real, active evacuation operation before exporting its masterlist.');
  }

  const placements = await fetchPagedRows(() => supabase
    .from('room_placements')
    .select('id, household_id, center_id, room_id, event_id, status, check_in_at')
    .eq('event_id', event.id)
    .eq('status', 'Evacuated')
    .not('center_id', 'is', null)
    .order('check_in_at', { ascending: false }));

  const latestPlacementByHousehold = new Map();
  placements.forEach((placement) => {
    if (placement.household_id && !latestPlacementByHousehold.has(placement.household_id)) {
      latestPlacementByHousehold.set(placement.household_id, placement);
    }
  });

  const placedHouseholdIds = [...latestPlacementByHousehold.keys()];
  const [placedHouseholds, legacyActiveHouseholds] = await Promise.all([
    fetchHouseholdsByIds(placedHouseholdIds),
    event.declared_at
      ? fetchPagedRows(() => supabase
        .from('households')
        .select(HOUSEHOLD_ROSTER_SELECT)
        .eq('evacuee_status', 'Active')
        .not('center_id', 'is', null)
        .not('room_id', 'is', null)
        .gte('created_at', event.declared_at)
        .order('id', { ascending: true }))
      : Promise.resolve([]),
  ]);

  if (placedHouseholds.length !== placedHouseholdIds.length) {
    throw new Error('Could not load all household records for the active operation placements.');
  }

  const householdsById = new Map(
    [...placedHouseholds, ...legacyActiveHouseholds].map((household) => [household.id, household])
  );
  const currentPlacements = [...latestPlacementByHousehold.values()];
  const currentHouseholdIds = new Set(placedHouseholdIds);

  legacyActiveHouseholds.forEach((household) => {
    if (currentHouseholdIds.has(household.id)) return;
    currentHouseholdIds.add(household.id);
    currentPlacements.push({
      household_id: household.id,
      center_id: household.center_id,
      room_id: household.room_id,
      event_id: event.id,
      status: 'Evacuated',
    });
  });

  const latestStatuses = await fetchLatestOperationStatuses(
    [...currentHouseholdIds],
    event.declared_at
  );
  const eligiblePlacements = currentPlacements.filter((placement) => {
    const household = householdsById.get(placement.household_id);
    const status = String(household?.evacuee_status || '').trim().toLowerCase();
    const latestOperationStatus = String(
      latestStatuses.get(placement.household_id) || ''
    ).trim().toLowerCase();
    return household &&
      (!status || status === 'active') &&
      latestOperationStatus !== 'decamped' &&
      latestOperationStatus !== 'returned home';
  });
  const centerIds = [...new Set(eligiblePlacements.map((placement) => placement.center_id).filter(Boolean))];
  if (!eligiblePlacements.length || !centerIds.length) {
    throw new Error('There are no current evacuees in this active operation to export.');
  }

  const { data: centers, error: centersError } = await supabase
    .from('evacuation_centers')
    .select('id, name, location')
    .in('id', centerIds);
  if (centersError) throw centersError;

  const centersById = new Map((centers || []).map((center) => [center.id, center]));
  if (centersById.size !== centerIds.length) {
    throw new Error('Could not load evacuation center names for all current evacuee placements.');
  }

  return {
    placements: eligiblePlacements,
    householdsById,
    centersById,
  };
}

function asList(value) {
  return Array.isArray(value) ? value : value == null ? [] : [value];
}

function relationRecord(value) {
  return Array.isArray(value) ? value[0] || {} : value || {};
}

function normalizedValues(values) {
  return asList(values).map((value) => String(value).toUpperCase().replace(/[^A-Z0-9]/g, ''));
}

function containsValue(values, pattern) {
  return normalizedValues(values).some((value) => value.includes(pattern));
}

function aggregateYesNo(values) {
  const knownValues = values.filter((value) => value === true || value === false);
  if (knownValues.includes(true)) return 'Yes';
  if (knownValues.length && knownValues.every((value) => value === false)) return 'No';
  return '';
}

function joinUnique(values) {
  return [...new Set(values.flatMap(asList)
    .map((value) => String(value || '').trim())
    .filter(Boolean))].join('; ');
}

function getAgeValue(person, household, isHead) {
  const fallbackAge = person.age ?? (isHead ? household.head_age : null);
  return Number(person.age_value) === 0 && Number(fallbackAge) > 0
    ? fallbackAge
    : person.age_value ?? fallbackAge;
}

function formatAge(person, household, isHead) {
  const age = getAgeValue(person, household, isHead);
  if (age === null || age === undefined || age === '') return '';
  const unit = String(person.age_unit || 'Years').toLowerCase();
  return unit.startsWith('year') ? age : `${age} ${unit}`;
}

function ageInYears(person, household, isHead) {
  const age = Number(getAgeValue(person, household, isHead));
  if (!Number.isFinite(age)) return null;
  const unit = String(person.age_unit || 'Years').toLowerCase();
  if (unit.startsWith('month')) return age / 12;
  if (unit.startsWith('day')) return age / 365;
  return age;
}

function buildHouseholdRows(household) {
  const profile = relationRecord(household.profile);
  const members = asList(household.members);
  const headName = String(household.head_name || '').trim();
  const headIndex = members.findIndex((member) => (
    member.is_household_head ||
    String(member.relationship_to_head || '').trim().toLowerCase() === 'head' ||
    (
      headName &&
      String(member.full_name || '').trim().toLowerCase() === headName.toLowerCase()
    )
  ));
  const resolvedHeadName = headName || members[headIndex]?.full_name || '';
  const orderedMembers = headIndex > 0
    ? [members[headIndex], ...members.filter((_, index) => index !== headIndex)]
    : [...members];
  const hasHeadMember = headIndex >= 0;
  const people = [...orderedMembers];
  if (!hasHeadMember && resolvedHeadName) {
    people.unshift({
      full_name: resolvedHeadName,
      age: household.head_age,
      age_unit: 'Years',
      occupation: household.head_occupation,
      vulnerabilities: household.vulnerabilities,
      is_household_head: true,
    });
  }
  if (!people.length) people.push({ full_name: resolvedHeadName, is_household_head: true });

  const memberProfiles = members.map((member) => relationRecord(member.profile));
  const familyCategories = [
    ...asList(household.vulnerabilities),
    ...members.flatMap((member) => [
      ...asList(member.category),
      ...asList(member.vulnerabilities),
    ]),
  ];
  const singleParent = (
    containsValue(familyCategories, 'SINGLEPARENT') ||
    containsValue(familyCategories, 'SOLOPARENT')
  );
  const monthlyIncomeValue = Number(profile.monthly_income);
  const memberIncome = memberProfiles.reduce(
    (total, memberProfile) => total + (Number(memberProfile.monthly_income) || 0),
    0
  );
  const monthlyIncome = Number.isFinite(monthlyIncomeValue) && monthlyIncomeValue > 0
    ? monthlyIncomeValue
    : memberIncome || profile.monthly_income || '';
  const governmentAssistance = joinUnique([
    profile.gov_assistance_availed,
    ...memberProfiles.map((memberProfile) => memberProfile.gov_assistance_availed),
  ]) || aggregateYesNo([
    profile.has_received_government_assistance,
    ...memberProfiles.map((memberProfile) => memberProfile.has_received_government_assistance),
  ]);
  const assistanceYears = joinUnique([
    profile.government_assistance_year,
    ...memberProfiles.map((memberProfile) => memberProfile.government_assistance_year),
  ]);
  const otherIncomeSources = joinUnique([
    profile.other_income_source,
    ...memberProfiles.map((memberProfile) => memberProfile.other_income_source),
  ]);
  const floodLevels = joinUnique([
    profile.flood_depth_level,
    ...memberProfiles.map((memberProfile) => memberProfile.flood_depth_level),
  ]);
  const housingRemarks = joinUnique([
    profile.characteristics_remarks,
    ...memberProfiles.map((memberProfile) => memberProfile.characteristics_remarks),
  ]);
  const reliefAssistance = aggregateYesNo([
    profile.has_received_relief_assistance,
    ...memberProfiles.map((memberProfile) => memberProfile.has_received_relief_assistance),
  ]);

  return people.map((person, index) => {
    const isHead = person.is_household_head || index === 0 ||
      String(person.full_name || '').trim().toLowerCase() === resolvedHeadName.toLowerCase();
    const personVulnerabilities = [
      ...asList(person.category),
      ...asList(person.vulnerabilities),
      ...(isHead ? asList(household.vulnerabilities) : []),
    ];
    const years = ageInYears(person, household, isHead);

    return {
      'Household Number': household.household_code || household.id || '',
      Purok: household.purok || '',
      Barangay: household.barangay || '',
      'Name of Household Head': index === 0 ? resolvedHeadName : '',
      "Name/s of Household member/s": person.full_name || '',
      Age: formatAge(person, household, isHead),
      Occupation: person.occupation || (isHead ? household.head_occupation : '') || '',
      'Person with Disability': (
        containsValue(personVulnerabilities, 'DISABIL') ||
        containsValue(personVulnerabilities, 'PWD')
      ) ? 'Yes' : '',
      'Senior Citizen': (
        containsValue(personVulnerabilities, 'SENIORCITIZEN') ||
        (years !== null && years >= 60)
      ) ? 'Yes' : '',
      'Single Parent': singleParent ? 'Yes' : '',
      'Household Income per Family (Monthly)': monthlyIncome,
      'Other Source of Income': otherIncomeSources,
      'Government Assistance Availed': governmentAssistance,
      'Year Acquired': assistanceYears,
      Flood: floodLevels,
      'Relief Assistance Received': reliefAssistance,
      'Housing Characteristics / Remarks': housingRemarks,
    };
  });
}

function createSheetName(center, usedNames) {
  const baseName = String(center.name || center.location || 'Evacuation Center')
    .replace(/[\\/?*[\]:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 31) || 'Evacuation Center';
  let name = baseName;
  let suffix = 2;
  while (usedNames.has(name.toLowerCase())) {
    const ending = ` (${suffix})`;
    name = `${baseName.slice(0, 31 - ending.length)}${ending}`;
    suffix += 1;
  }
  usedNames.add(name.toLowerCase());
  return name;
}

function addWorksheetLayout(worksheet) {
  const range = XLSX.utils.decode_range(worksheet['!ref']);
  const widths = [];
  for (let column = range.s.c; column <= range.e.c; column += 1) {
    const header = worksheet[XLSX.utils.encode_cell({ r: 0, c: column })];
    const headerText = String(header?.v || '');
    widths.push({ wch: Math.min(Math.max(headerText.length + 3, 14), 42) });
    if (header) {
      header.s = {
        fill: { fgColor: { rgb: MASTERLIST_HEADER_COLORS[column] || 'DCE8DF' } },
        font: { name: 'Arial', sz: 9, bold: true, color: { rgb: '17251D' } },
        alignment: { horizontal: 'center', vertical: 'center', wrapText: true },
        border: THIN_BORDER,
      };
    }
  }
  worksheet['!cols'] = widths;
  worksheet['!rows'] = [{ hpt: 56 }];
  worksheet['!freeze'] = {
    xSplit: 0,
    ySplit: 1,
    topLeftCell: 'A2',
    activePane: 'bottomLeft',
    state: 'frozen',
  };
  worksheet['!autofilter'] = {
    ref: XLSX.utils.encode_range({
      s: { r: 0, c: range.s.c },
      e: { r: range.e.r, c: range.e.c },
    }),
  };
  return worksheet;
}

export async function downloadExcelBackup(event) {
  const { placements, householdsById, centersById } = await fetchCurrentOperationData(event);
  const householdsByCenter = new Map();
  placements.forEach((placement) => {
    const rows = householdsByCenter.get(placement.center_id) || [];
    rows.push(householdsById.get(placement.household_id));
    householdsByCenter.set(placement.center_id, rows);
  });

  const workbook = XLSX.utils.book_new();
  const usedSheetNames = new Set();
  let memberRowsCount = 0;
  [...householdsByCenter.entries()]
    .sort(([leftId], [rightId]) => (
      String(centersById.get(leftId)?.name || '').localeCompare(
        String(centersById.get(rightId)?.name || '')
      )
    ))
    .forEach(([centerId, households]) => {
      const center = centersById.get(centerId);
      const records = households
        .sort((left, right) => String(left.household_code || left.head_name || '')
          .localeCompare(String(right.household_code || right.head_name || '')))
        .flatMap(buildHouseholdRows);
      if (!records.length) return;

      memberRowsCount += records.length;
      const worksheet = XLSX.utils.aoa_to_sheet([
        MASTERLIST_HEADERS,
        ...records.map((record) => MASTERLIST_HEADERS.map((header) => record[header])),
      ]);
      addWorksheetLayout(worksheet);
      XLSX.utils.book_append_sheet(
        workbook,
        worksheet,
        createSheetName(center, usedSheetNames)
      );
    });

  const date = new Date().toISOString().slice(0, 10);
  const filename = `MSWDO_Vinzons_Current_Operation_Masterlist_${date}.xlsx`;
  XLSX.writeFile(workbook, filename);

  return {
    filename,
    householdsCount: placements.length,
    membersCount: memberRowsCount,
    centersCount: householdsByCenter.size,
    operationName: event.event_name,
  };
}
