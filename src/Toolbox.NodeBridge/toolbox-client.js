'use strict';

/**
 * shared-node/toolbox-client.js
 * ---------------------------------------------------------------------------
 * 零依赖轻量桥接模块：让仓库内所有 Node.js 插件透明接入 Toolbox.Host 统一认证网关。
 * - 自动读取宿主注入的环境变量：TOOLBOX_PLUGIN_MODE / TOOLBOX_HOST_URL / TOOLBOX_PLUGIN_ID / TOOLBOX_PLUGIN_SECRET
 * - 所有 Dataverse 请求走 /_host/proxy/{connId}/dataverse/...，自动获得：
 *     Online (Global / 21Vianet / GCC) + OP 本地版 (AD NTLM/Kerberos / IFD ADFS) + 自签名证书 + 429 退避
 * - 所有 Power Automate 请求走 /_host/proxy/{connId}/powerautomate/...（同账号 MSAL 静默复换 Token）
 */

function isPluginMode() {
  return process.env.TOOLBOX_PLUGIN_MODE === '1'
    && Boolean(process.env.TOOLBOX_HOST_URL)
    && Boolean(process.env.TOOLBOX_PLUGIN_SECRET);
}

function hostBase() {
  return String(process.env.TOOLBOX_HOST_URL || '').replace(/\/+$/, '');
}

function authHeaders(extra = {}) {
  return {
    'X-Toolbox-Plugin-Secret': process.env.TOOLBOX_PLUGIN_SECRET || '',
    'X-Toolbox-Plugin-Id': process.env.TOOLBOX_PLUGIN_ID || '',
    ...extra,
  };
}

async function getConnections() {
  if (!isPluginMode()) return null;
  const res = await fetch(`${hostBase()}/_host/api/connections`, {
    headers: authHeaders({ Accept: 'application/json' }),
  });
  const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (!res.ok || !data.ok) throw new Error(data.error || `获取工作台连接失败 (HTTP ${res.status})`);
  return data;
}

async function getConnectionContext(connId = 'active') {
  if (!isPluginMode()) return null;
  const res = await fetch(`${hostBase()}/_host/api/connections/${encodeURIComponent(connId)}/context`, {
    headers: authHeaders({ Accept: 'application/json' }),
  });
  const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (!res.ok || !data.ok) {
    const err = new Error(data.error || `连接不可用 (HTTP ${res.status})`);
    err.statusCode = res.status;
    throw err;
  }
  return data;
}

async function getToken(connId = 'active', audience = 'dataverse', allowInteractive = false) {
  if (!isPluginMode()) return null;
  const res = await fetch(`${hostBase()}/_host/api/connections/${encodeURIComponent(connId)}/token`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json', Accept: 'application/json' }),
    body: JSON.stringify({ audience, allowInteractive }),
  });
  const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (!res.ok || !data.ok) {
    const err = new Error(data.error || `获取 Token 失败 (HTTP ${res.status})`);
    err.statusCode = res.status;
    err.hint = data.hint || null;
    throw err;
  }
  return data;
}

async function dataverseFetch(relativePath, { connId = 'active', method = 'GET', headers = {}, body = undefined } = {}) {
  if (!isPluginMode()) throw new Error('当前未运行在 Toolbox.Host 插件模式下');
  const rel = String(relativePath || '').replace(/^\/+/, '');
  const url = `${hostBase()}/_host/proxy/${encodeURIComponent(connId)}/dataverse/${rel}`;
  const reqHeaders = authHeaders({
    Accept: 'application/json',
    Prefer: 'odata.include-annotations="OData.Community.Display.V1.FormattedValue"',
    ...headers,
  });
  return fetch(url, { method, headers: reqHeaders, body });
}

async function dataverseJson(relativePath, opts = {}) {
  const res = await dataverseFetch(relativePath, opts);
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* ignore */ }
  if (!res.ok) {
    const odataMsg = json && json.error && (json.error.message || json.error);
    const err = new Error(odataMsg || `Dataverse Web API HTTP ${res.status}: ${text.slice(0, 240)}`);
    err.statusCode = res.status;
    err.hint = json && json.hint ? json.hint : null;
    throw err;
  }
  return json;
}

async function powerAutomateFetch(relativePath, { connId = 'active', method = 'GET', headers = {}, body = undefined } = {}) {
  if (!isPluginMode()) throw new Error('当前未运行在 Toolbox.Host 插件模式下');
  const rel = String(relativePath || '').replace(/^\/+/, '');
  const url = `${hostBase()}/_host/proxy/${encodeURIComponent(connId)}/powerautomate/${rel}`;
  return fetch(url, {
    method,
    headers: authHeaders({ Accept: 'application/json', ...headers }),
    body,
  });
}

function readLabel(labelObj) {
  if (!labelObj || typeof labelObj !== 'object') return '';
  if (labelObj.UserLocalizedLabel && labelObj.UserLocalizedLabel.Label) return labelObj.UserLocalizedLabel.Label;
  if (Array.isArray(labelObj.LocalizedLabels) && labelObj.LocalizedLabels[0] && labelObj.LocalizedLabels[0].Label) {
    return labelObj.LocalizedLabels[0].Label;
  }
  return '';
}

const OPTIONSET_CAST_RULES = [
  {
    cast: 'Microsoft.Dynamics.CRM.PicklistAttributeMetadata',
    match: (attrType, typeName) => attrType === 'picklist' || typeName === 'picklisttype',
  },
  {
    cast: 'Microsoft.Dynamics.CRM.StateAttributeMetadata',
    match: (attrType, typeName) => attrType === 'state' || typeName === 'statetype',
  },
  {
    cast: 'Microsoft.Dynamics.CRM.StatusAttributeMetadata',
    match: (attrType, typeName) => attrType === 'status' || typeName === 'statustype',
  },
  {
    cast: 'Microsoft.Dynamics.CRM.MultiSelectPicklistAttributeMetadata',
    match: (attrType, typeName) => attrType === 'multiselectpicklist' || typeName === 'multiselectpicklisttype',
  },
];

function detectNeededOptionSetCasts(attrs, unsupportedCasts) {
  const needed = [];
  for (const rule of OPTIONSET_CAST_RULES) {
    if (unsupportedCasts.has(rule.cast)) continue;
    const found = attrs.some((a) => {
      const attrType = String(a.attributeType || '').toLowerCase();
      const typeName = String(a.type || '').toLowerCase();
      return rule.match(attrType, typeName);
    });
    if (found) needed.push(rule.cast);
  }
  return needed;
}

function isUnsupportedCastError(err) {
  if (!err) return false;
  if (err.statusCode === 404) return true;
  if (err.statusCode === 400 && /MultiSelectPicklistAttributeMetadata|not found|does not exist|unrecognized/i.test(String(err.message || ''))) {
    return true;
  }
  return false;
}

/**
 * 面向所有 Dataverse 插件的标准只读 Web API 辅助集合（自动兼容 Online 与 OP v8.2~v9.2）。
 */
function createDataverseHelper(connId = 'active') {
  const entitySetCache = new Map();
  const entityMetaCache = new Map();
  const unsupportedOptionSetCasts = new Set();

  async function listTables() {
    const data = await dataverseJson(
      'EntityDefinitions?$select=LogicalName,SchemaName,DisplayName,EntitySetName,PrimaryIdAttribute,PrimaryNameAttribute,IsCustomEntity,ObjectTypeCode',
      { connId },
    );
    const items = (data && Array.isArray(data.value) ? data.value : []).map((e) => {
      const key = e.LogicalName ? String(e.LogicalName).toLowerCase() : '';
      if (key) {
        entityMetaCache.set(key, e);
        if (e.EntitySetName) entitySetCache.set(key, e.EntitySetName);
      }
      return {
        logicalName: e.LogicalName,
        schemaName: e.SchemaName,
        displayName: readLabel(e.DisplayName) || e.SchemaName || e.LogicalName,
        entitySetName: e.EntitySetName,
        primaryIdAttribute: e.PrimaryIdAttribute,
        primaryNameAttribute: e.PrimaryNameAttribute,
        isCustom: Boolean(e.IsCustomEntity),
        objectTypeCode: e.ObjectTypeCode,
      };
    });
    return items;
  }

  async function resolveEntityMeta(logicalName) {
    const key = String(logicalName || '').trim().toLowerCase();
    if (entityMetaCache.has(key)) return entityMetaCache.get(key);
    const data = await dataverseJson(
      `EntityDefinitions(LogicalName='${encodeURIComponent(key)}')?$select=LogicalName,SchemaName,DisplayName,EntitySetName,PrimaryIdAttribute,PrimaryNameAttribute,IsCustomEntity,ObjectTypeCode`,
      { connId },
    );
    if (data) {
      entityMetaCache.set(key, data);
      if (data.EntitySetName) entitySetCache.set(key, data.EntitySetName);
    }
    return data;
  }

  async function describeTable(logicalName) {
    const key = String(logicalName || '').trim().toLowerCase();
    const encodedKey = encodeURIComponent(key);
    const attrsPromise = dataverseJson(
      `EntityDefinitions(LogicalName='${encodedKey}')/Attributes?$select=LogicalName,SchemaName,DisplayName,AttributeType,AttributeTypeName,IsPrimaryId,IsPrimaryName,RequiredLevel,IsCustomAttribute,IsValidForRead`,
      { connId },
    );
    const metaPromise = entityMetaCache.has(key)
      ? Promise.resolve(entityMetaCache.get(key))
      : resolveEntityMeta(key);

    const [meta, attrsRes] = await Promise.all([metaPromise, attrsPromise]);
    const attrs = (attrsRes && Array.isArray(attrsRes.value) ? attrsRes.value : []).map((a) => ({
      logicalName: a.LogicalName,
      schemaName: a.SchemaName,
      displayName: readLabel(a.DisplayName) || a.SchemaName || a.LogicalName,
      type: (a.AttributeTypeName && a.AttributeTypeName.Value) || a.AttributeType || 'Unknown',
      attributeType: a.AttributeType || null,
      isPrimaryId: Boolean(a.IsPrimaryId),
      isPrimaryName: Boolean(a.IsPrimaryName),
      requiredLevel: (a.RequiredLevel && a.RequiredLevel.Value) || null,
      isCustom: Boolean(a.IsCustomAttribute),
      isValidForRead: a.IsValidForRead !== false,
    }));

    // 按实际存在的字段类型裁剪并并发补全 OptionSet 选项；v8.2 OP 不支持的类型记入会话级黑名单避免反复 404
    const optionMap = new Map();
    const castsToFetch = detectNeededOptionSetCasts(attrs, unsupportedOptionSetCasts);
    if (castsToFetch.length > 0) {
      await Promise.all(castsToFetch.map(async (cast) => {
        try {
          const optRes = await dataverseJson(
            `EntityDefinitions(LogicalName='${encodedKey}')/Attributes/${cast}?$select=LogicalName&$expand=OptionSet($select=Options)`,
            { connId },
          );
          for (const item of (optRes && Array.isArray(optRes.value) ? optRes.value : [])) {
            const opts = item.OptionSet && Array.isArray(item.OptionSet.Options)
              ? item.OptionSet.Options.map((o) => ({ value: o.Value, label: readLabel(o.Label) }))
              : [];
            if (opts.length) optionMap.set(String(item.LogicalName).toLowerCase(), opts);
          }
        } catch (err) {
          if (isUnsupportedCastError(err)) {
            unsupportedOptionSetCasts.add(cast);
          }
          // 单个选项集派生类型失败不影响基础字段返回
        }
      }));
    }

    for (const a of attrs) {
      const opts = optionMap.get(String(a.logicalName).toLowerCase());
      if (opts) a.options = opts;
    }

    return {
      logicalName: meta.LogicalName,
      schemaName: meta.SchemaName,
      displayName: readLabel(meta.DisplayName) || meta.SchemaName || meta.LogicalName,
      entitySetName: meta.EntitySetName,
      primaryIdAttribute: meta.PrimaryIdAttribute,
      primaryNameAttribute: meta.PrimaryNameAttribute,
      columns: attrs,
    };
  }

  async function getEntitySetName(logicalName) {
    const key = String(logicalName || '').trim().toLowerCase();
    if (entitySetCache.has(key)) return entitySetCache.get(key);
    const meta = await resolveEntityMeta(key);
    return meta.EntitySetName || `${key}s`;
  }

  async function queryRecords(logicalName, { select = null, filter = null, orderby = null, top = 50 } = {}) {
    const entitySet = await getEntitySetName(logicalName);
    const params = [];
    if (Array.isArray(select) && select.length) params.push(`$select=${select.join(',')}`);
    if (filter) params.push(`$filter=${encodeURIComponent(filter)}`);
    if (orderby) params.push(`$orderby=${encodeURIComponent(orderby)}`);
    if (top) params.push(`$top=${Number(top)}`);
    const qs = params.length ? `?${params.join('&')}` : '';
    const data = await dataverseJson(`${entitySet}${qs}`, { connId });
    return (data && Array.isArray(data.value)) ? data.value : [];
  }

  async function getRecord(logicalName, recordId, { select = null } = {}) {
    const entitySet = await getEntitySetName(logicalName);
    const cleanId = String(recordId || '').replace(/[{}]/g, '').trim();
    const qs = (Array.isArray(select) && select.length) ? `?$select=${select.join(',')}` : '';
    return dataverseJson(`${entitySet}(${cleanId})${qs}`, { connId });
  }

  return {
    listTables,
    describeTable,
    resolveEntityMeta,
    getEntitySetName,
    queryRecords,
    getRecord,
  };
}

module.exports = {
  isPluginMode,
  hostBase,
  authHeaders,
  getConnections,
  getConnectionContext,
  getToken,
  dataverseFetch,
  dataverseJson,
  powerAutomateFetch,
  createDataverseHelper,
  readLabel,
};
