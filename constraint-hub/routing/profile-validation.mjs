export function validateRoutingProfileSemantics(profile, artifactTypes = []) {
  const errors = [];
  const disciplines = new Set(profile?.disciplines || []);
  for (const [discipline, signals] of Object.entries(profile?.signals || {})) {
    if (!disciplines.has(discipline)) errors.push(`signals references unknown discipline ${discipline}`);
    if (!Array.isArray(signals) || !signals.length) errors.push(`signals for ${discipline} must not be empty`);
  }
  for (const [discipline, targets] of Object.entries(profile?.closure || {})) {
    if (!disciplines.has(discipline) || targets.some(target => !disciplines.has(target))) errors.push(`invalid routing closure for ${discipline}`);
  }
  for (const [type, mapped] of Object.entries(profile?.artifactDisciplines || {})) {
    if (mapped.some(discipline => !disciplines.has(discipline))) errors.push(`invalid artifact discipline mapping for ${type}`);
  }
  if (artifactTypes.length) {
    const actual = Object.keys(profile?.artifactDisciplines || {}).sort();
    const expected = [...artifactTypes].sort();
    if (JSON.stringify(actual) !== JSON.stringify(expected)) errors.push('artifact discipline mappings are incomplete');
  }
  const visiting = new Set(), visited = new Set();
  function visit(discipline) {
    if (visiting.has(discipline)) { errors.push(`routing discipline closure cycle at ${discipline}`); return; }
    if (visited.has(discipline)) return;
    visiting.add(discipline);
    for (const target of profile?.closure?.[discipline] || []) visit(target);
    visiting.delete(discipline); visited.add(discipline);
  }
  for (const discipline of disciplines) visit(discipline);
  return [...new Set(errors)];
}
