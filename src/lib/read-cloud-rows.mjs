// Read a complete account-scoped table even when the API enforces a smaller
// row limit than the one requested. Never return a partial result on failure.
export async function readCloudRows(client, table, columns, key, userId) {
  const rows = [], seen = new Set();
  let cursor = null;
  for (let page = 0; page < 10000; page++) {
    let query = client.from(table).select(columns, {count:'exact'})
      .eq('user_id', userId).order(key, {ascending:true}).limit(500);
    if (cursor !== null) query = query.gt(key, cursor);
    const {data, error, count, status} = await query;
    if (error) {
      if (status !== undefined && typeof error === 'object') Object.assign(error, {status});
      throw error;
    }
    if (!Array.isArray(data) || !Number.isSafeInteger(count) || count < 0) throw new Error('云端学习数据读取不完整');
    if (!data.length) {
      if (count !== 0) throw new Error('云端学习数据读取不完整');
      return rows;
    }
    for (const row of data) {
      const value = row?.[key];
      if (typeof value !== 'string' || !value || seen.has(value)) throw new Error('云端学习数据顺序或标识无效');
      seen.add(value);rows.push(row);cursor=value;
    }
  }
  throw new Error('云端学习数据页数过多，请稍后重试');
}
