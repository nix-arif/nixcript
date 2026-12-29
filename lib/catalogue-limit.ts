// Limits for how many items one catalogue PDF may contain. Shared by the page, the editor and the API.
export const CATALOGUE_DEFAULT_MAX_ITEMS = 500;
// Hard ceiling, not a promise: the PDF is built inside one 60-second request (images are fetched per item),
// so a catalogue this big may still time out; the generator then says so.
export const CATALOGUE_HARD_MAX_ITEMS = 5000;
