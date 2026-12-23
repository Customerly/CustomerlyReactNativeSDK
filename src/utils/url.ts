export const MESSENGER_ORIGIN = "https://customerly.io";
/** The address of the document that the SDK builds, so its cookies and storage are those of the messenger. */
export const MESSENGER_URL = `${MESSENGER_ORIGIN}/`;

/** Only the document of the SDK, not the other pages of the same site. */
export const isMessengerUrl = (url: string): boolean => url === "about:blank" || url.split("#")[0] === MESSENGER_URL;
