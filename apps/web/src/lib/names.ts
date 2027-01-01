/*
 * People's names as the deal pages say them: a first name, the way people talk ("Ama Atinga" is
 * "Ama"). A made-up guest of the demo site ("Guest buyer 1234", docs/DEMO.md) has no first name:
 * their whole name is who they are, so it stays whole, as the server's texts and menus say it.
 */

const GUEST_NAME = /^Guest (buyer|farmer|driver) \d{4}$/;

/** "Ama Atinga" → "Ama"; a guest's made-up name stays whole. */
export const firstName = (name: string): string => {
  const trimmed = name.trim();
  if (GUEST_NAME.test(trimmed)) return trimmed;
  return trimmed.split(/\s+/)[0] ?? name;
};
