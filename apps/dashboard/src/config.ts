declare const __PUBLIC_MODE__: boolean;

/**
 * Public mode is baked in at build time: `GLITCHROUTE_PUBLIC_MODE=1` builds the marketing site,
 * an unset value builds a private installation that opens on the administrator sign-in page.
 * Changing it requires a rebuild and redeploy. It never affects server-side authorisation.
 */
export const PUBLIC_MODE: boolean = typeof __PUBLIC_MODE__ === "boolean" ? __PUBLIC_MODE__ : false;
