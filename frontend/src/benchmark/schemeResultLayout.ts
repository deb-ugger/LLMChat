/** 默认每行最多五张；新增一行时拆分末行，再从上到下补满。 */
export function schemeResultBalancedRows(count: number, maxPerRow = 5): number[] {
  if (count <= 0) return [];
  const limit = Math.max(1, Math.floor(maxPerRow));
  if (count <= limit) return [count];
  const fullRows = Math.max(0, Math.ceil(count / limit) - 2);
  const remaining = count - fullRows * limit;
  const last = Math.max(Math.floor((limit + 1) / 2), remaining - limit);
  return [...Array<number>(fullRows).fill(limit), remaining - last, last];
}
