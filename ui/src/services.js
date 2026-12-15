export const covers = ({ budget }, date) =>
  !date || ((!budget.start || budget.start <= date) && (!budget.end || date <= budget.end));

/**
 * Budgets, each with its loose services and its sections of services, in Productive's order.
 * Only services matching every word of the query are kept.
 */
export function groupByBudget(services, query) {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const groups = new Map();
  for (const s of services) {
    const text = `${s.budget.name} ${s.section ?? ''} ${s.name}`.toLowerCase();
    if (!words.every((w) => text.includes(w))) continue;
    if (!groups.has(s.budget.id)) groups.set(s.budget.id, { id: s.budget.id, name: s.budget.name, services: [], sections: [] });
    const budget = groups.get(s.budget.id);
    if (!s.section) {
      budget.services.push(s);
      continue;
    }
    let section = budget.sections.find((x) => x.name === s.section);
    if (!section) budget.sections.push((section = { name: s.section, services: [] }));
    section.services.push(s);
  }
  return [...groups.values()];
}

// "[RBC146] - RBC Thought Leadership (2026/12)" and "(2027/01)" are the same budget in different months.
const series = (name) => name.replace(/\s*\(\d{4}[/-]\d{1,2}\)\s*$/, '').toLowerCase();

/**
 * The service this person last used on this ticket. If that month's budget has ended, the same
 * service in the same client's current budget, but only when there is exactly one match.
 */
export function resolveLast(services, last, date) {
  if (!last) return null;
  const usable = services.filter((s) => covers(s, date));
  const same = usable.find((s) => s.id === last.serviceId);
  if (same) return same;
  const next = usable.filter((s) => s.name === last.service && series(s.budget.name) === series(last.budget));
  return next.length === 1 ? next[0] : null;
}
