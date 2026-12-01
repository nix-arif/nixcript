// A picture that failed to load before the page became interactive fired its error with nothing listening,
// so it stays a broken-image icon. Give the <img> `ref={reloadIfFailed}`: it is loaded again, and its
// onError now runs (try the next file type, or show the "no picture" mark).
export function reloadIfFailed(img: HTMLImageElement | null) {
  const src = img?.getAttribute("src");
  if (img && src && img.complete && img.naturalWidth === 0) img.setAttribute("src", src);
}
