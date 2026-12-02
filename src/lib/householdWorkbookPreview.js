import * as XLSX from 'xlsx';

export const REVIEW_WORKBOOK_COLUMNS = {
  households: [
    'household_code', 'head_name', 'head_age', 'head_sex', 'barangay', 'purok',
    'head_occupation', 'vulnerabilities', 'center_id', 'designated_center_id',
    'room_id', 'stub_code', 'stub_issued', 'stub_issued_at', 'stub_issued_by',
    'evacuee_status', 'source_file', 'source_sheet', 'source_row',
    'review_status', 'review_notes',
  ],
  members: [
    'household_code', 'member_sequence', 'full_name', 'age', 'age_value',
    'age_unit', 'sex', 'relationship_to_head', 'occupation',
    'is_household_head', 'vulnerabilities', 'source_file', 'source_sheet',
    'source_row', 'review_status', 'review_notes',
  ],
  householdProfiles: [
    'household_code', 'monthly_income', 'gov_assistance_availed',
    'characteristics_remarks', 'has_worked_dole', 'dole_employment_year',
    'has_received_government_assistance', 'government_assistance_year',
    'has_received_relief_assistance', 'other_income_source', 'flood_depth_level',
    'source_file', 'source_sheet', 'source_row', 'review_status', 'review_notes',
  ],
  memberProfiles: [
    'household_code', 'member_sequence', 'monthly_income',
    'gov_assistance_availed', 'characteristics_remarks', 'has_worked_dole',
    'dole_employment_year', 'has_received_government_assistance',
    'government_assistance_year', 'has_received_relief_assistance',
    'other_income_source', 'flood_depth_level', 'source_file', 'source_sheet',
    'source_row', 'review_status', 'review_notes',
  ],
  sourceMap: [
    'source_file', 'source_sheet', 'source_column_header', 'canonical_sheet',
    'canonical_column', 'mapping_rule_or_question', 'decision_status', 'review_notes',
  ],
};

const BARANGAYS = [
  ['aguitit', 'Aguit-it'],
  ['banocboc', 'Banocboc'],
  ['barangayipoblacion', 'Barangay I (Poblacion)'],
  ['barangayiiipoblacion', 'Barangay III (Poblacion)'],
  ['barangayiipoblacion', 'Barangay II (Poblacion)'],
  ['cagbalogo', 'Cagbalogo'],
  ['calangcawannorte', 'Calangcawan Norte'],
  ['calangcawansur', 'Calangcawan Sur'],
  ['guinacutan', 'Guinacutan'],
  ['mangcawayan', 'Mangcawayan'],
  ['mangcayo', 'Mangcayo'],
  ['manlucugan', 'Manlucugan'],
  ['matango', 'Matango'],
  ['napilihan', 'Napilihan'],
  ['pinagtigasan', 'Pinagtigasan'],
  ['sabang', 'Sabang'],
  ['santodomingo', 'Santo Domingo'],
  ['singi', 'Singi'],
  ['sula', 'Sula'],
];

const normalize = (value) => String(value ?? '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
const text = (value) => String(value ?? '').trim();
const truthy = (value) => /^(yes|y|true|1|x|\/|check|checked|pensioner)$/i.test(text(value));

function findHeaderMapping(row) {
  const mapping = {};
  row.forEach((value, index) => {
    const header = normalize(value);
    if (!header) return;

    if (!mapping.headName && (
      header.includes('nameofhouseholdhead') ||
      header.includes('householdheadname') ||
      header === 'headname' ||
      header === 'punongpamilya'
    )) mapping.headName = index;
    if (!mapping.memberName && (
      header.includes('nameofhouseholdmember') ||
      header.includes('namesofhouseholdmember') ||
      header.includes('namesnumberoffamilies') ||
      header.includes('membersandindividuals') ||
      header === 'householdmembername' ||
      header === 'membername' ||
      header === 'dependents'
    )) mapping.memberName = index;
    if (mapping.age === undefined && (header === 'age' || header === 'edad')) mapping.age = index;
    if (mapping.sex === undefined && ['sex', 'gender', 'kasarian'].includes(header)) mapping.sex = index;
    if (mapping.purok === undefined && header.includes('purok')) mapping.purok = index;
    if (mapping.occupation === undefined && (header.includes('occupation') || header.includes('hanapbuhay'))) {
      mapping.occupation = index;
    }
    if (mapping.pwd === undefined && (header.includes('disability') || header === 'pwd')) mapping.pwd = index;
    if (mapping.senior === undefined && header.includes('senior')) mapping.senior = index;
    if (mapping.soloParent === undefined && header.includes('soloparent')) mapping.soloParent = index;
    if (mapping.income === undefined && (header.includes('monthlyincome') || header.includes('householdincome'))) {
      mapping.income = index;
    }
    if (mapping.assistance === undefined && header.includes('assistance')) mapping.assistance = index;
    if (mapping.flood === undefined && header.includes('flood')) mapping.flood = index;
    if (mapping.remarks === undefined && (
      header.includes('characteristic') || header.includes('housing') || header.includes('remark')
    )) mapping.remarks = index;
  });

  if (mapping.headName === undefined || mapping.memberName === undefined) return null;
  return mapping;
}

function detectHeader(rows) {
  let best = null;
  const limit = Math.min(rows.length, 20);
  for (let index = 0; index < limit; index += 1) {
    const mapping = findHeaderMapping(rows[index]);
    if (!mapping) continue;
    const score = Object.keys(mapping).length;
    if (!best || score > best.score) best = { index, mapping, score };
  }
  return best;
}

function resolveBarangay(fileName, sheetName) {
  const filenameKey = normalize(fileName);
  const sheetKey = normalize(sheetName);
  return BARANGAYS.find(([key]) => filenameKey.includes(key) || sheetKey.includes(key))?.[1] || '';
}

function resolvePurok(sheetName, value) {
  const source = text(value) || text(sheetName);
  const match = source.match(/(?:purok|prk\.?|p)\s*#?\s*(\d+|[ivxlcdm]+)/i)
    || source.match(/^\s*(\d+|[ivxlcdm]+)\s*$/i);
  if (!match) return '';
  const roman = { I: '1', II: '2', III: '3', IV: '4', V: '5', VI: '6', VII: '7', VIII: '8' };
  return `Purok ${roman[match[1].toUpperCase()] || match[1]}`;
}

function parseAge(value) {
  const raw = text(value);
  if (!raw) return { age: '', ageValue: '', ageUnit: 'Years' };
  const match = raw.match(/(\d+)\s*(years?|yrs?|months?|mos?|days?)?/i);
  if (!match) return { age: '', ageValue: '', ageUnit: 'Years' };

  const ageValue = Number(match[1]);
  if (!Number.isFinite(ageValue) || ageValue < 0) return { age: '', ageValue: '', ageUnit: 'Years' };
  const unitText = (match[2] || '').toLowerCase();
  const ageUnit = unitText.startsWith('month') || unitText.startsWith('mo')
    ? 'Months'
    : unitText.startsWith('day')
      ? 'Days'
      : 'Years';
  if (ageUnit === 'Years' && ageValue > 125) return { age: '', ageValue: '', ageUnit: 'Years' };
  return {
    age: ageUnit === 'Years' ? ageValue : 0,
    ageValue,
    ageUnit,
  };
}

function splitMemberNames(value) {
  const raw = text(value);
  if (!raw || /^\d+\s*members?$/i.test(raw)) return [];
  return raw
    .split(/\r?\n|[;|]/)
    .map((name) => name.replace(/^\s*(?:\d+[.)]|[-*•])\s*/, '').trim())
    .filter(Boolean);
}

function stableHash(value) {
  let hash = 2166136261;
  for (const char of value) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36).toUpperCase().padStart(7, '0');
}

function parseSex(value) {
  const normalized = text(value).toLowerCase();
  if (['male', 'm'].includes(normalized)) return 'Male';
  if (['female', 'f'].includes(normalized)) return 'Female';
  return '';
}

function inferLegacySex(name, isHead) {
  const femaleMarkers = isHead
    ? ['MARIA', 'ANA', 'FE', 'MRS', 'GLORIA']
    : ['MARIA', 'ANA', 'MAE', 'JANE', 'ROSE'];
  const normalizedName = text(name).toUpperCase();
  return femaleMarkers.some((marker) => normalizedName.includes(marker)) ? 'Female' : 'Male';
}

function normalizeVulnerabilities(pwdValue, seniorValue, soloParentValue, ageValue, ageUnit) {
  const vulnerabilities = [];
  const pwdText = text(pwdValue).toUpperCase();
  const seniorText = text(seniorValue).toUpperCase();
  const soloParentText = text(soloParentValue).toUpperCase();

  if (truthy(pwdValue) || pwdText.includes('PWD') || pwdText.includes('DISABILITY')) {
    vulnerabilities.push('Person with Disability (PWD)');
  }
  if (
    truthy(seniorValue) ||
    (ageUnit === 'Years' && Number(ageValue) >= 60) ||
    seniorText.includes('PENSION')
  ) {
    vulnerabilities.push('Senior Citizen');
  }
  if (truthy(soloParentValue) || soloParentText.includes('SOLO')) {
    vulnerabilities.push('Solo Parent');
  }
  return vulnerabilities;
}

function parseYesNo(value) {
  const normalized = text(value).toLowerCase();
  if (['yes', 'y', 'true', '1'].includes(normalized)) return true;
  if (['no', 'n', 'false', '0'].includes(normalized)) return false;
  return null;
}

function parseIncome(value) {
  const raw = text(value);
  if (!raw) return '';
  const parsed = Number(raw.replace(/[₱,$\s]/g, '').replace(/,/g, ''));
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function addIssue(result, code, message, source) {
  result.issueCounts[code] = (result.issueCounts[code] || 0) + 1;
  if (result.issues.length < 20) result.issues.push({ code, message, ...source });
}

function getProfileValues(value, mapping, headerRow, source, result) {
  const profile = {
    monthly_income: '',
    gov_assistance_availed: [],
    characteristics_remarks: text(value('remarks')),
    has_worked_dole: null,
    dole_employment_year: '',
    has_received_government_assistance: null,
    government_assistance_year: '',
    has_received_relief_assistance: null,
    other_income_source: '',
    flood_depth_level: text(value('flood')),
  };
  const notes = [];

  if (text(value('income'))) {
    const income = parseIncome(value('income'));
    if (income === null) {
      notes.push(`Income needs review; source value was "${text(value('income'))}".`);
      addIssue(result, 'invalid_income', 'Household income is not a valid non-negative number.', source);
    } else {
      profile.monthly_income = income;
    }
  }
  if (mapping.assistance !== undefined && text(value('assistance'))) {
    const sourceHeader = normalize(headerRow[mapping.assistance]);
    const answer = parseYesNo(value('assistance'));
    if (answer === null) {
      notes.push(`Assistance value needs review; source value was "${text(value('assistance'))}".`);
      addIssue(result, 'unclear_assistance', 'Assistance value is not a clear Yes/No answer.', source);
    } else if (sourceHeader.includes('relief')) {
      profile.has_received_relief_assistance = answer;
    } else if (sourceHeader.includes('government') || sourceHeader.includes('dole') || sourceHeader.includes('aics')) {
      profile.has_received_government_assistance = answer;
    } else {
      notes.push(`Confirm the meaning of this assistance field: "${text(value('assistance'))}".`);
      addIssue(result, 'unclear_assistance_mapping', 'Assistance column meaning needs review.', source);
    }
  }

  const hasData = profile.monthly_income !== '' ||
    profile.characteristics_remarks ||
    profile.has_received_government_assistance !== null ||
    profile.has_received_relief_assistance !== null ||
    profile.flood_depth_level ||
    notes.length > 0;
  return { profile, notes, hasData };
}

function sourceMapRows(fileName, sheetName, headerRow, mapping) {
  const fields = [
    ['headName', 'Households_Review', 'head_name'],
    ['memberName', 'Members_Review', 'full_name'],
    ['age', 'Members_Review', 'age_value / age_unit'],
    ['sex', 'Members_Review', 'sex'],
    ['purok', 'Households_Review', 'purok'],
    ['occupation', 'Members_Review', 'occupation'],
    ['pwd', 'Members_Review', 'vulnerabilities'],
    ['senior', 'Members_Review', 'vulnerabilities'],
    ['soloParent', 'Members_Review', 'vulnerabilities'],
    ['income', 'Household_Profiles_Review', 'monthly_income'],
    ['assistance', 'Household_Profiles_Review', 'assistance field'],
    ['flood', 'Household_Profiles_Review', 'flood_depth_level'],
    ['remarks', 'Household_Profiles_Review', 'characteristics_remarks'],
  ];
  return fields.filter(([key]) => mapping[key] !== undefined).map(([key, sheet, column]) => {
    const header = text(headerRow[mapping[key]]);
    const normalizedHeader = normalize(header);
    const assistanceColumn = normalizedHeader.includes('relief')
      ? 'has_received_relief_assistance'
      : normalizedHeader.includes('government') || normalizedHeader.includes('dole') || normalizedHeader.includes('aics')
        ? 'has_received_government_assistance'
        : 'needs review';
    const targetColumn = key === 'assistance' ? assistanceColumn : column;
    return {
      source_file: fileName,
      source_sheet: sheetName,
      source_column_header: header,
      canonical_sheet: sheet,
      canonical_column: targetColumn,
      mapping_rule_or_question: `Suggested mapping from source column "${header}".`,
      decision_status: 'PENDING',
      review_notes: key === 'assistance' && assistanceColumn === 'needs review'
        ? 'The source header does not identify which assistance field this represents.'
        : '',
    };
  });
}

function parseOneWorkbook(fileName, buffer, result) {
  if (!/\.(xlsx|xls)$/i.test(fileName)) {
    throw new Error(`${fileName}: choose an Excel .xlsx or .xls workbook.`);
  }
  const workbook = XLSX.read(buffer, { type: 'array', cellDates: false });
  let workbookHouseholds = 0;
  let workbookMembers = 0;

  for (const sheetName of workbook.SheetNames) {
    if (/^(read[_ ]?me|instructions?|draft|sheet1)$/i.test(sheetName)) continue;
    const sheet = workbook.Sheets[sheetName];
    if (Object.values(sheet).some((cell) => cell && typeof cell === 'object' && cell.f)) {
      addIssue(
        result,
        'formula_cells',
        'This worksheet contains formulas. Replace them with reviewed values before importing.',
        { file: fileName, sheet: sheetName, row: 1 }
      );
    }
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: true });
    const header = detectHeader(rows);
    if (!header) {
      addIssue(
        result,
        'unsupported_sheet',
        'This worksheet was skipped because its household columns were not recognized.',
        { file: fileName, sheet: sheetName, row: 1 }
      );
      continue;
    }

    const headerRow = rows[header.index];
    result.mappings.push(...sourceMapRows(fileName, sheetName, headerRow, header.mapping));
    const barangay = resolveBarangay(fileName, sheetName);
    const codePrefix = stableHash(`${fileName}|${sheetName}`);
    let currentHousehold = null;
    let householdIndex = 0;

    for (let rowIndex = header.index + 1; rowIndex < rows.length; rowIndex += 1) {
      const row = rows[rowIndex];
      const value = (key) => header.mapping[key] === undefined ? '' : row[header.mapping[key]];
      const headName = text(value('headName'));
      const memberValue = value('memberName');
      const memberNames = splitMemberNames(memberValue);
      if (!headName && !memberNames.length) continue;

      const source = { file: fileName, sheet: sheetName, row: rowIndex + 1 };
      if (headName) {
        householdIndex += 1;
        const householdCode = `IMP-${codePrefix}-${String(householdIndex).padStart(5, '0')}`;
        const parsedAge = parseAge(value('age'));
        const ageDefaulted = parsedAge.ageValue === '';
        const age = ageDefaulted ? { age: 0, ageValue: 0, ageUnit: 'Years' } : parsedAge;
        const parsedSex = parseSex(value('sex'));
        const sexInferred = !parsedSex;
        const sex = parsedSex || inferLegacySex(headName, true);
        const sourcePurok = resolvePurok(sheetName, value('purok'));
        const purok = sourcePurok || 'Unassigned';
        const resolvedBarangay = barangay || 'Unassigned';
        const vulnerabilities = normalizeVulnerabilities(
          value('pwd'),
          value('senior'),
          value('soloParent'),
          age.ageValue,
          age.ageUnit
        );
        const rowNotes = [];
        if (ageDefaulted) {
          rowNotes.push('Head age defaulted to 0 by the existing import script because the source age was missing or unclear; verify.');
          addIssue(result, 'defaulted_head_age', 'Head age defaulted to 0 by the existing script.', source);
        }
        if (sexInferred) {
          rowNotes.push(`Head sex inferred as ${sex} using the existing script name rules; verify.`);
          addIssue(result, 'inferred_head_sex', `Head sex inferred as ${sex} using the existing script rules.`, source);
        }
        if (!barangay) {
          rowNotes.push('Barangay defaulted to Unassigned because it could not be determined from the source filename or sheet.');
          addIssue(result, 'unassigned_barangay', 'Barangay defaulted to Unassigned.', source);
        }
        if (!sourcePurok) {
          rowNotes.push('Purok defaulted to Unassigned because it could not be determined from the source sheet or column.');
          addIssue(result, 'unassigned_purok', 'Purok defaulted to Unassigned.', source);
        }

        currentHousehold = {
          household_code: householdCode,
          head_name: headName,
          head_age: age.age,
          head_sex: sex,
          barangay: resolvedBarangay,
          purok,
          head_occupation: text(value('occupation')),
          vulnerabilities,
          source_file: fileName,
          source_sheet: sheetName,
          source_row: rowIndex + 1,
          review_status: rowNotes.length ? 'NEEDS CLARIFICATION' : 'PENDING',
          review_notes: rowNotes.join(' '),
          sex_inferred: sexInferred,
          age_defaulted: ageDefaulted,
          members: [],
        };
        result.households.push(currentHousehold);
        workbookHouseholds += 1;

        const profileData = getProfileValues(
          value,
          header.mapping,
          headerRow,
          source,
          result
        );
        if (profileData.hasData) {
          result.householdProfiles.push({
            household_code: householdCode,
            ...profileData.profile,
            source_file: fileName,
            source_sheet: sheetName,
            source_row: rowIndex + 1,
            review_status: profileData.notes.length ? 'NEEDS CLARIFICATION' : 'PENDING',
            review_notes: profileData.notes.join(' '),
          });
          result.memberProfiles.push({
            household_code: householdCode,
            member_sequence: 1,
            ...profileData.profile,
            source_file: fileName,
            source_sheet: sheetName,
            source_row: rowIndex + 1,
            review_status: profileData.notes.length ? 'NEEDS CLARIFICATION' : 'PENDING',
            review_notes: profileData.notes.join(' '),
          });
        }

        const headMember = {
          household_code: householdCode,
          member_sequence: 1,
          full_name: headName,
          age: age.age,
          age_value: age.ageValue,
          age_unit: age.ageUnit,
          sex,
          relationship_to_head: 'HEAD',
          occupation: text(value('occupation')),
          is_household_head: true,
          vulnerabilities,
          source_file: fileName,
          source_sheet: sheetName,
          source_row: rowIndex + 1,
          review_status: rowNotes.length ? 'NEEDS CLARIFICATION' : 'PENDING',
          review_notes: rowNotes.join(' '),
          sex_inferred: sexInferred,
          age_defaulted: ageDefaulted,
        };
        result.members.push(headMember);
        currentHousehold.members.push(headMember);
        workbookMembers += 1;
      } else if (!currentHousehold) {
        addIssue(result, 'orphan_member', 'Member row appears before a household head; it was not attached.', source);
        continue;
      }

      for (const memberName of memberNames) {
        if (memberName.toLowerCase() === currentHousehold.head_name.toLowerCase()) continue;
        const parsedAge = headName
          ? { age: '', ageValue: '', ageUnit: 'Years' }
          : parseAge(value('age'));
        const ageDefaulted = parsedAge.ageValue === '';
        const age = ageDefaulted ? { age: 0, ageValue: 0, ageUnit: 'Years' } : parsedAge;
        const parsedSex = headName ? '' : parseSex(value('sex'));
        const sexInferred = !parsedSex;
        const sex = parsedSex || inferLegacySex(memberName, false);
        const memberNotes = [];
        if (ageDefaulted) {
          memberNotes.push('Member age defaulted to 0 by the existing import script because the source age was missing or unclear; verify.');
          addIssue(result, 'defaulted_member_age', 'Member age defaulted to 0 by the existing script.', source);
        }
        if (sexInferred) {
          memberNotes.push(`Member sex inferred as ${sex} using the existing script name rules; verify.`);
          addIssue(result, 'inferred_member_sex', `Member sex inferred as ${sex} using the existing script rules.`, source);
        }
        const memberVulnerabilities = normalizeVulnerabilities(
          value('pwd'),
          value('senior'),
          value('soloParent'),
          age.ageValue,
          age.ageUnit
        );
        const member = {
          household_code: currentHousehold.household_code,
          member_sequence: currentHousehold.members.length + 1,
          full_name: memberName,
          age: age.age,
          age_value: age.ageValue,
          age_unit: age.ageUnit,
          sex,
          relationship_to_head: 'MEMBER',
          occupation: text(value('occupation')),
          is_household_head: false,
          vulnerabilities: memberVulnerabilities,
          source_file: fileName,
          source_sheet: sheetName,
          source_row: rowIndex + 1,
          review_status: memberNotes.length ? 'NEEDS CLARIFICATION' : 'PENDING',
          review_notes: memberNotes.join(' '),
          sex_inferred: sexInferred,
          age_defaulted: ageDefaulted,
        };
        result.members.push(member);
        currentHousehold.members.push(member);
        workbookMembers += 1;

        if (!headName && memberNames.length === 1) {
          const profileData = getProfileValues(
            value,
            header.mapping,
            headerRow,
            source,
            result
          );
          if (profileData.hasData) {
            result.memberProfiles.push({
              household_code: currentHousehold.household_code,
              member_sequence: member.member_sequence,
              ...profileData.profile,
              source_file: fileName,
              source_sheet: sheetName,
              source_row: rowIndex + 1,
              review_status: profileData.notes.length ? 'NEEDS CLARIFICATION' : 'PENDING',
              review_notes: profileData.notes.join(' '),
            });
          }
        } else if (!headName && memberNames.length > 1 && (
          text(value('income')) || text(value('assistance')) || text(value('flood')) || text(value('remarks'))
        )) {
          addIssue(result, 'ambiguous_member_profile', 'Profile values cannot be assigned safely to multiple names in one source row.', source);
        }
      }
    }
  }

  result.sources.push({ file: fileName, households: workbookHouseholds, members: workbookMembers });
}

export function parseHouseholdWorkbooks(files) {
  const result = {
    households: [],
    members: [],
    householdProfiles: [],
    memberProfiles: [],
    mappings: [],
    sources: [],
    issues: [],
    issueCounts: {},
  };

  for (const file of files) {
    parseOneWorkbook(file.name, file.buffer, result);
  }

  if (!result.households.length) {
    throw new Error('No supported household rows were found. Check that the workbook has household-head and member-name columns.');
  }

  const seenCodes = new Set();
  for (const household of result.households) {
    if (seenCodes.has(household.household_code)) {
      household.review_status = 'NEEDS CLARIFICATION';
      household.review_notes = `${household.review_notes} Duplicate generated code within the selected files.`.trim();
      addIssue(result, 'duplicate_batch_code', 'Generated household code is duplicated within the selected files.', {
        file: household.source_file,
        sheet: household.source_sheet,
        row: household.source_row,
      });
    }
    seenCodes.add(household.household_code);
  }

  const mappingsBySource = new Set();
  result.mappings = result.mappings.filter((mapping) => {
    const key = `${mapping.source_file}|${mapping.source_sheet}|${mapping.source_column_header}|${mapping.canonical_column}`;
    if (mappingsBySource.has(key)) return false;
    mappingsBySource.add(key);
    return true;
  });

  const blockingIssueCodes = new Set([
    'unsupported_sheet',
    'formula_cells',
    'orphan_member',
    'invalid_income',
    'unclear_assistance',
    'unclear_assistance_mapping',
    'ambiguous_member_profile',
    'duplicate_batch_code',
  ]);
  const blockingIssues = Object.entries(result.issueCounts)
    .filter(([code]) => blockingIssueCodes.has(code))
    .reduce((sum, [, count]) => sum + count, 0);
  const inferredSexCounts = result.members.reduce((counts, member) => {
    if (member.sex_inferred) {
      counts[member.sex.toLowerCase()] += 1;
    }
    return counts;
  }, { male: 0, female: 0 });

  return {
    ...result,
    counts: {
      households: result.households.length,
      members: result.members.length,
      householdProfiles: result.householdProfiles.length,
      memberProfiles: result.memberProfiles.length,
      mappings: result.mappings.length,
      issues: Object.values(result.issueCounts).reduce((sum, count) => sum + count, 0),
      inferredSex: inferredSexCounts.male + inferredSexCounts.female,
      inferredMale: inferredSexCounts.male,
      inferredFemale: inferredSexCounts.female,
      defaultedAges: result.members.filter((member) => member.age_defaulted).length,
      unassignedBarangays: result.issueCounts.unassigned_barangay || 0,
      unassignedPuroks: result.issueCounts.unassigned_purok || 0,
      blockingIssues,
    },
    notice: 'Preview and validation only. The workbook stays in your browser until you request a database check.',
  };
}
