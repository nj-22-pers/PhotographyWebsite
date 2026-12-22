import "server-only";

// Used for preview secret validation and draft reads only.
export const token = process.env.SANITY_API_READ_TOKEN;
