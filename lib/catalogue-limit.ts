// Limits for how many items one catalogue PDF may contain. Shared by the page, the editor and the API.
export const CATALOGUE_DEFAULT_MAX_ITEMS = 500;
// Hard ceiling: the PDF is built inside one 60-second request, so it cannot be raised without bound.
export const CATALOGUE_HARD_MAX_ITEMS = 2000;
