// Candidate reader for migration 006. Do not apply any returned marker until
// the complete read succeeds; a short page may be a server-imposed row limit.
export async function readScreenshotDeletions(client, userId) {
  if (typeof userId !== 'string' || !userId) throw new Error('缺少截图所属账号');
  const ids = [];
  let cursor = null;
  for (let page = 0; page < 10000; page++) {
    let query = client.from('study_attachment_deletions')
      .select('attachment_id', { count: 'exact' }).eq('user_id', userId)
      .not('deleted_at', 'is', null).order('attachment_id', { ascending: true }).limit(500);
    if (cursor !== null) query = query.gt('attachment_id', cursor);
    const { data, error, count, status } = await query;
    if (error) {
      if (['42P01','PGRST205'].includes(error.code)) throw new Error('云端尚未更新截图同步结构，请先在 Supabase 运行项目迁移 006');
      if (status !== undefined && typeof error === 'object') Object.assign(error, { status });
      throw error;
    }
    if (!Array.isArray(data) || !Number.isSafeInteger(count) || count < 0) throw new Error('截图删除标记读取不完整');
    if (!data.length) {
      if (count !== 0) throw new Error('截图删除标记读取不完整');
      return ids;
    }
    for (const row of data) {
      const id = row?.attachment_id;
      if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id) || (cursor !== null && id <= cursor)) {
        throw new Error('截图删除标记顺序或标识无效');
      }
      ids.push(id);
      cursor = id;
    }
  }
  throw new Error('截图删除标记页数过多，请稍后重试');
}
