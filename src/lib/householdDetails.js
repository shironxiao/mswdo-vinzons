function isEmptyDetailValue(value) {
  return /^(none|null|undefined|n\/a|na|\/)$/i.test(
    String(value == null ? '' : value).trim()
  );
}

export function formatHouseholdDetailValue(value) {
  if (Array.isArray(value)) {
    return value
      .map((item) => String(item == null ? '' : item).trim())
      .filter((item) => item && !isEmptyDetailValue(item))
      .join(', ');
  }
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (value == null) return '';
  const formatted = String(value).trim();
  return isEmptyDetailValue(formatted) ? '' : formatted;
}

export function getHouseholdPersonDetails(
  person,
  {
    includeVulnerabilities = false,
    includeHouseholdCharacteristics = false,
    household = null,
  } = {}
) {
  const details = [
    ['Age', person.ageValue ?? person.age],
    ['Sex', person.sex],
    ['Relationship', person.relationship],
    ['Occupation', person.occupation || person.headOccupation],
    ['Barangay', household?.barangay],
    ['Purok / Sitio', household?.purok],
    ['Room', person.roomName || person.room || household?.room],
    ['Vulnerabilities', person.vulnerabilities],
    ['Monthly income', person.monthlyIncome],
    ['Worked in DOLE before', person.hasWorkedDole],
    ['DOLE employment year', person.doleEmploymentYear],
    ['Received government assistance', person.hasReceivedGovernmentAssistance],
    ['Government assistance', person.govAssistanceAvailed],
    ['Government assistance year', person.governmentAssistanceYear],
    ['Received relief assistance', person.hasReceivedReliefAssistance],
    ['Other income source', person.otherIncomeSource],
    ['Flood depth', person.floodDepthLevel],
    [
      includeHouseholdCharacteristics ? 'Characteristics of the House' : 'Additional remarks',
      person.characteristicsRemarks,
    ],
  ];

  if (person.ageUnit) {
    const ageIndex = details.findIndex(([label]) => label === 'Age');
    if (ageIndex >= 0 && formatHouseholdDetailValue(details[ageIndex][1])) {
      details[ageIndex][1] = `${formatHouseholdDetailValue(details[ageIndex][1])} ${person.ageUnit}`;
    }
  }

  return details.filter(([label, value]) => (
    (includeVulnerabilities || label !== 'Vulnerabilities') && formatHouseholdDetailValue(value)
  ));
}

export function getHouseholdDetailRows(form) {
  return [
    ['Age', form.age],
    ['Sex', form.sex],
    ['Occupation', form.headOccupation],
    ['Barangay', form.barangay],
    ['Purok / Sitio', form.purok],
    ['Evacuation center', form.center],
    ['Room', form.room],
    ['Vulnerabilities', form.vulnerabilities],
    ...getHouseholdPersonDetails(form, {
      includeVulnerabilities: true,
      includeHouseholdCharacteristics: true,
    }).filter(([label]) => ![
      'Age', 'Sex', 'Occupation', 'Vulnerabilities',
    ].includes(label)),
  ].filter(([, value]) => formatHouseholdDetailValue(value));
}
