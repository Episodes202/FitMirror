/* Optional cloud transport: called only by explicit cloud-page actions. */
const KEY = 'fitmirror.cloud.v1';
let pending = null;
let downloadedRevision = null;
let downloadContext = null;
function read() {
  const saved = wx.getStorageSync(KEY);
  return saved && saved.version === 1
    ? saved
    : {
        version: 1,
        enabled: false,
        url: 'http://127.0.0.1:8000',
        identities: {},
        tokens: {},
        last_status: '尚未连接',
        last_sync_at: null,
        last_error: '',
        generation: 0,
      };
}
function write(value) {
  wx.setStorageSync(KEY, value);
}
function identity(config) {
  return config.identities[config.url] || null;
}
function state() {
  const c = read(),
    user = identity(c);
  return {
    enabled: c.enabled,
    url: c.url,
    has_identity: !!user,
    user_id: user && user.user_id,
    nickname: user && user.nickname,
    revision: user && user.revision !== undefined ? user.revision : 0,
    remote_revision: user && user.remote_revision,
    requires_restore: !!(user && user.requires_restore),
    leaderboard_opt_in: !!(user && user.leaderboard_opt_in),
    display_name: (user && user.display_name) || '',
    last_status: c.last_status,
    last_sync_at: c.last_sync_at,
    last_error: c.last_error,
    mode: c.enabled ? 'connected' : 'local',
  };
}
function connectionDraft() {
  const c = read();
  return { url: c.url, token: c.tokens[c.url] || '' };
}
function saveIdentity(data, recoveryKey) {
  const c = read(),
    prior = identity(c) || {},
    sameIdentity = prior.user_id === data.user_id;
  const user = Object.assign({}, sameIdentity ? prior : {}, data, {
    key: recoveryKey || (sameIdentity ? prior.key : undefined),
    remote_revision: data.revision || 0,
  });
  if (sameIdentity && prior.revision !== undefined) {
    user.revision = prior.revision;
    user.requires_restore = !!prior.requires_restore;
  } else if ((data.revision || 0) > 0) {
    user.revision = 0;
    user.requires_restore = true;
  } else {
    user.revision = 0;
    user.requires_restore = false;
  }
  delete user.recovery_key;
  c.identities[c.url] = user;
  c.enabled = true;
  c.last_error = '';
  write(c);
  return state();
}
function errorFrom(response) {
  const detail = response && response.detail;
  const error = new Error(
    typeof detail === 'string'
      ? detail
      : detail && detail.code === 'revision_conflict'
        ? '云端版本已更新，请先查看云备份，再选择恢复合并或明确覆盖。'
        : detail && typeof detail.message === 'string'
          ? detail.message
          : Array.isArray(detail)
            ? detail.map((item) => item.msg).join('；')
            : '云服务未完成此次操作，请稍后重试。'
  );
  if (detail && typeof detail === 'object') {
    error.code = detail.code;
    error.revision = detail.revision;
  }
  return error;
}
function stale() {
  const error = new Error('连接状态已变化，旧云操作结果未应用；本机数据保留。');
  error.code = 'stale_operation';
  return error;
}
function current(context) {
  const c = read();
  return c.url === context.url && (c.generation || 0) === context.generation;
}
function send(path, method = 'GET', body, options = {}) {
  const config = read(),
    user = identity(config),
    context = { url: config.url, generation: config.generation || 0 };
  if (!options.allowDisconnected && !config.enabled)
    return Promise.reject(new Error('请先显式连接云服务；本机训练不受影响。'));
  const header = { 'Content-Type': 'application/json' };
  if (config.tokens[config.url]) header.Authorization = 'Bearer ' + config.tokens[config.url];
  if (user && user.key) header['X-FitMirror-Cloud-Key'] = user.key;
  return new Promise((resolve, reject) =>
    wx.request({
      url: config.url + path,
      method,
      data: body,
      timeout: 45000,
      header,
      success: (response) => {
        if (!current(context)) {
          reject(stale());
          return;
        }
        if (response.statusCode >= 200 && response.statusCode < 300) {
          resolve(response.data);
          return;
        }
        const error = errorFrom(response.data);
        error.status = response.statusCode;
        reject(error);
      },
      fail: () =>
        reject(
          current(context)
            ? new Error('无法连接云服务。本次云操作未完成，本机数据与训练仍可使用。')
            : stale()
        ),
    })
  );
}
function failed(error) {
  if (error.code === 'stale_operation') return error;
  const c = read();
  c.last_error = error.message;
  c.last_status = error.code === 'revision_conflict' ? '需要处理云版本冲突' : '云操作失败，可重试';
  write(c);
  return error;
}
async function connect(options) {
  const url = String(options.url || '')
    .trim()
    .replace(/\/+$/, '');
  if (!/^https?:\/\/[^\s/]+(?::\d+)?(?:\/[^\s]*)?$/.test(url))
    throw new Error('请输入完整的云服务 http:// 或 https:// 地址');
  const c = read();
  c.generation = (c.generation || 0) + 1;
  downloadContext = null;
  c.url = url;
  c.tokens[url] = String(options.token || '').trim();
  c.enabled = false;
  c.last_status = '正在连接';
  write(c);
  const context = { url: c.url, generation: c.generation };
  try {
    let result,
      key = String(options.recovery_key || '').trim();
    if (key) {
      result = await send(
        '/api/cloud/identity/restore',
        'POST',
        { recovery_key: key },
        { allowDisconnected: true }
      );
    } else if (identity(c)) {
      result = await send('/api/cloud/me', 'GET', undefined, { allowDisconnected: true });
    } else {
      const profile = await require('./local-store').route('/api/profile');
      if (!current(context)) throw stale();
      result = await send(
        '/api/cloud/identity',
        'POST',
        { nickname: profile.nickname.slice(0, 24) },
        { allowDisconnected: true }
      );
      key = result.recovery_key;
    }
    saveIdentity(result, key, !!identity(c) && !options.recovery_key);
    const next = read();
    next.last_status = '已连接 · 训练仍在本机';
    write(next);
    return state();
  } catch (error) {
    throw failed(error);
  }
}
function disconnect() {
  const c = read();
  c.generation = (c.generation || 0) + 1;
  downloadContext = null;
  c.enabled = false;
  c.last_status = '已切回本地模式';
  c.last_error = '';
  write(c);
  pending = null;
  return state();
}
async function refreshIdentity() {
  try {
    const result = await send('/api/cloud/me');
    saveIdentity(result, null, true);
    return state();
  } catch (error) {
    throw failed(error);
  }
}
function recoveryKey() {
  const user = identity(read());
  if (!user || !user.key) throw new Error('当前服务尚未创建云身份');
  return user.key;
}
async function download() {
  try {
    const response = await send('/api/cloud/backup');
    const c = read(),
      user = identity(c);
    downloadedRevision = response.revision;
    downloadContext = {
      url: c.url,
      generation: c.generation || 0,
      user_id: user && user.user_id,
      snapshot: JSON.stringify(response.snapshot),
      revision: response.revision,
    };
    if (user) user.remote_revision = response.revision;
    c.last_status = response.snapshot ? '已读取云备份，等待选择恢复方式' : '云端还没有备份';
    c.last_error = '';
    write(c);
    return response;
  } catch (error) {
    throw failed(error);
  }
}
async function backup(options = {}) {
  try {
    const local = require('./local-store');
    if (options.overwrite) {
      const remote = await download();
      pending = null;
      const c = read();
      identity(c).revision = remote.revision;
      identity(c).requires_restore = false;
      write(c);
    }
    const c = read(),
      user = identity(c);
    if (!c.enabled || !user) throw new Error('请先连接云服务');
    if (user.requires_restore) {
      const error = new Error('该云身份已有备份。请先查看并恢复合并，或明确选择用本机覆盖云端。');
      error.code = 'revision_conflict';
      throw error;
    }
    const snapshot = local.snapshot();
    if (snapshot.sessions.length > 500 || snapshot.calibrations.length > 100)
      throw new Error(
        '云备份最多支持 500 条训练和 100 个校准版本。请先导出并整理需要备份的记录；本机历史未被删除。'
      );
    const encoded = JSON.stringify(snapshot);
    if (encodeURIComponent(encoded).replace(/%[0-9A-F]{2}/g, 'x').length > 8 * 1024 * 1024)
      throw new Error('本机快照超过 8 MB 云备份上限。请先导出并整理记录；没有上传或删除数据。');
    const stamp = local.publicInfo().updated_at;
    if (
      !pending ||
      pending.userId !== user.user_id ||
      pending.stamp !== stamp ||
      options.overwrite
    ) {
      pending = {
        userId: user.user_id,
        stamp,
        body: { base_revision: user.revision || 0, request_id: local.id('backup'), snapshot },
      };
    }
    const result = await send('/api/cloud/backup', 'POST', pending.body);
    const saved = read(),
      current = identity(saved);
    current.revision = result.revision;
    current.requires_restore = false;
    saved.last_sync_at = result.updated_at || Date.now();
    saved.last_status = '本机分析记录已备份';
    saved.last_error = '';
    write(saved);
    pending = null;
    return result;
  } catch (error) {
    throw failed(error);
  }
}
function previewRestore(snapshot) {
  return require('./local-store').previewRestore(snapshot);
}
function applyRestore(snapshot, strategy, revision) {
  const context = read(),
    currentUser = identity(context);
  if (
    !downloadContext ||
    !context.enabled ||
    context.url !== downloadContext.url ||
    (context.generation || 0) !== downloadContext.generation ||
    !currentUser ||
    currentUser.user_id !== downloadContext.user_id ||
    JSON.stringify(snapshot) !== downloadContext.snapshot ||
    (revision !== undefined && revision !== downloadContext.revision)
  )
    throw stale();
  const result = require('./local-store').restore(snapshot, strategy);
  const c = read();
  const user = identity(c);
  if (user) {
    user.revision = revision === undefined ? downloadedRevision : revision;
    user.requires_restore = false;
  }
  c.last_status = '云备份已合并到本机，尚未重新备份';
  c.last_error = '';
  write(c);
  pending = null;
  return result;
}
async function leaderboard(metric = 'sessions') {
  try {
    return await send('/api/cloud/leaderboard?metric=' + encodeURIComponent(metric) + '&limit=50');
  } catch (error) {
    throw failed(error);
  }
}
async function setLeaderboard(optIn, displayName) {
  try {
    const result = await send('/api/cloud/leaderboard/me', 'PATCH', {
      opt_in: !!optIn,
      display_name: String(displayName || '训练者')
        .trim()
        .slice(0, 24),
    });
    const c = read(),
      user = identity(c);
    user.leaderboard_opt_in = !!optIn;
    user.display_name = result.display_name || displayName;
    c.last_status = optIn ? '已自愿加入排行榜' : '已退出排行榜';
    c.last_error = '';
    write(c);
    return result;
  } catch (error) {
    throw failed(error);
  }
}
async function clearCloud() {
  try {
    const c = read(),
      user = identity(c);
    if (!user) throw new Error('尚未连接云身份');
    const result = await send('/api/cloud/data', 'DELETE', {
      base_revision: user.revision || 0,
      request_id: require('./local-store').id('delete-cloud'),
    });
    const next = read(),
      current = identity(next);
    current.revision = result.revision;
    current.leaderboard_opt_in = false;
    next.last_status = '云备份已删除，已退出排行；本机数据保留';
    next.last_sync_at = null;
    next.last_error = '';
    write(next);
    pending = null;
    return result;
  } catch (error) {
    throw failed(error);
  }
}
async function deleteIdentity() {
  try {
    await send('/api/cloud/identity', 'DELETE');
    const c = read();
    delete c.identities[c.url];
    c.generation = (c.generation || 0) + 1;
    downloadContext = null;
    c.enabled = false;
    c.last_status = '云身份已注销，恢复密钥已失效；本机数据保留';
    c.last_sync_at = null;
    c.last_error = '';
    write(c);
    pending = null;
    return state();
  } catch (error) {
    throw failed(error);
  }
}
module.exports = {
  state,
  connectionDraft,
  connect,
  disconnect,
  refreshIdentity,
  recoveryKey,
  download,
  backup,
  previewRestore,
  applyRestore,
  leaderboard,
  setLeaderboard,
  clearCloud,
  deleteIdentity,
};
