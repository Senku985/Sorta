/** Reads a setting from the environment, and says clearly which one is missing. */
export function setting(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing setting ${name}. See .env.example.`);
  return value;
}
