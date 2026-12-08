/**
 * True only inside `npm run sim`. Never on a real deployment, even if the variable is set
 * there by mistake: the sign-in page would become a list of people that does not exist.
 */
export const simMode = (env: NodeJS.ProcessEnv = process.env): boolean => env.F2M_SIM === '1' && env.NODE_ENV !== 'production' && !env.VERCEL;
