const normalize = (path: string) => path.replaceAll("\\", "/").toLowerCase();
export function jasnaImageDatasetPaths(imagePaths: readonly string[], catalog: readonly {path:string}[]): string[] {
  const folders = new Set(imagePaths.map(path => normalize(path).replace(/\/[^/]+$/, "/")));
  return [...new Set(catalog.filter(entry => folders.has(normalize(entry.path).replace(/[^/]+$/, "images/"))).map(entry => entry.path))];
}
