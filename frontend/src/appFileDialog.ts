// The Vite alias applies only to the package name. Normal desktop actions
// always use the original plugin. An API command can supply one synchronous pick.
import * as native from "../node_modules/@tauri-apps/plugin-dialog/dist-js/index.js";
export * from "../node_modules/@tauri-apps/plugin-dialog/dist-js/index.js";

type Pick = { paths: string[]; used: boolean };
let current: Pick | undefined;

export function withFileChoice(paths: unknown, action: () => void) {
  if (paths === undefined) { action(); return; }
  if (!Array.isArray(paths) || !paths.length || paths.some(p => typeof p !== "string" || !/^[A-Za-z]:[\\/]/.test(p) ||
    /[\0\r\n]/.test(p) || p.slice(2).includes(":"))) throw Error("paths 需要本机绝对路径数组");
  const choice = { paths, used: false };
  current = choice;
  try {
    action();
    if (!choice.used) throw Error("该操作未同步请求文件，请使用对应业务接口");
  } finally { current = undefined; }
}

function pick(choice: Pick, multiple: boolean, filters?: native.DialogFilter[]) {
  if (choice.used || (!multiple && choice.paths.length !== 1)) throw Error("选择的文件数量不符合要求");
  choice.used = true;
  const extensions = filters?.flatMap(row => row.extensions.map(ext => ext.toLowerCase()));
  if (extensions?.length && !extensions.includes("*") &&
      choice.paths.some(path => !extensions.some(ext => path.toLowerCase().endsWith("." + ext))))
    throw Error("文件扩展名不符合当前选择器要求");
  return multiple ? choice.paths : choice.paths[0];
}

export const open = ((options?: native.OpenDialogOptions) => current
  ? Promise.resolve(pick(current, !!options?.multiple, options?.filters))
  : native.open(options)) as typeof native.open;
export const save: typeof native.save = options => current
  ? Promise.resolve(pick(current, false, options?.filters) as string)
  : native.save(options);
