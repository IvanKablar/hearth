/** Unix seconds as date and time, in the browser's language and time zone. */
export const time = (seconds: number) => new Date(seconds * 1000).toLocaleString();
