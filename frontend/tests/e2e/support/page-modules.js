// Import in one evaluate and render from a synchronous one: a page function
// that awaits and then starts a large render can lose its promise to garbage
// collection, which Playwright reports as "Execution context was destroyed".
export function importPageModule(page, path) {
  return page.evaluateHandle((modulePath) => import(modulePath), path);
}
