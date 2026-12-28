// 卡密系统后端 API（Vercel Serverless Function）
// 数据存 Vercel KV（Upstash Redis），永久在线、多设备共享
// 路由：
//   GET  /api/kami?action=health           健康检查
//   POST /api/kami?action=login            管理员登录
//   POST /api/kami?action=generate         生成卡密（需登录）
//   GET  /api/kami?action=list             列出卡密（需登录）
//   POST /api/kami?action=disable          禁用/启用卡密（需登录）
//   POST /api/kami?action=delete           删除卡密（需登录）
//   POST /api/kami?action=verify           卡密验证（APK 端调用，无需登录）
//   POST /api/kami?action=activate         激活卡密（APK 端调用，绑定设备）

import { kv } from '@vercel/kv';

const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'KMi-2026-Admin!';
const KEYS_KEY = 'kami:keys';          // 卡密列表（hash）
const DEVICE_KEY = 'kami:device';      // 卡密 -> 设备ID 映射
const SESSION_KEY = 'kami:session';    // 管理员会话

const json = (code, body) => new Response(JSON.stringify(body), {
  status: code,
  headers: { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' },
});

const genKey = () => 'KM-' + Array.from(crypto.getRandomValues(new Uint8Array(12)))
  .map(b => b.toString(16).padStart(2, '0')).join('').toUpperCase()
  .match(/.{1,6}/g).join('-');

const now = () => Date.now();

async function getKeys() {
  const raw = await kv.hgetall(KEYS_KEY);
  const out = [];
  for (const [id, v] of Object.entries(raw || {})) {
    // @vercel/kv 的 hgetall 已自动 JSON.parse 值，若已是对象则直接用
    if (v && typeof v === 'object') { out.push(v); continue; }
    try { out.push(JSON.parse(v)); } catch { /* skip */ }
  }
  return out.sort((a, b) => b.createdAt - a.createdAt);
}

async function setKey(item) { await kv.hset(KEYS_KEY, { [item.id]: JSON.stringify(item) }); }
async function delKey(id) { await kv.hdel(KEYS_KEY, id); }

async function checkAuth(req) {
  const token = (req.headers.get('cookie') || '').match(/kami_session=([^;]+)/)?.[1];
  if (!token) return false;
  const uid = await kv.get(`${SESSION_KEY}:${token}`);
  return !!uid;
}

async function handler(req) {
  const url = new URL(req.url, 'http://localhost');
  const action = url.searchParams.get('action') || '';

  // CORS 预检
  if (req.method === 'OPTIONS') {    return new Response(null, { status: 204, headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    }});
  }

  try {
    // ---- 健康检查 ----
    if (action === 'health') {
      const keys = await getKeys();
      return json(200, { ok: true, total: keys.length, time: now() });
    }

    // ---- 管理员登录 ----
    if (action === 'login' && req.method === 'POST') {
      const body = await req.json().catch(() => ({}));
      if (body.password !== ADMIN_PASSWORD) return json(401, { error: '密码不正确' });
      const token = Array.from(crypto.getRandomValues(new Uint8Array(24))).map(b => b.toString(16).padStart(2, '0')).join('');
      await kv.set(`${SESSION_KEY}:${token}`, 'admin', { ex: 86400 });
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*',
          'Set-Cookie': `kami_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400` },
      });
    }

    // ---- 卡密验证（APK 端，无需登录）----
    if (action === 'verify' && req.method === 'POST') {
      const body = await req.json().catch(() => ({}));
      const key = String(body.key || '').trim().toUpperCase();
      if (!key) return json(400, { error: '卡密不能为空' });
      const keys = await getKeys();
      const item = keys.find(k => k.key === key);
      if (!item) return json(404, { error: '卡密不存在' });
      if (item.disabled) return json(403, { error: '卡密已被禁用' });
      if (item.used) {
        // 已激活：检查是否到期
        const expireAt = item.activatedAt + item.days * 86400000;
        if (now() > expireAt) return json(403, { error: '卡密已到期', expired: true });
        return json(200, { ok: true, status: 'active', deviceId: item.deviceId, expireAt, days: item.days });
      }
      return json(200, { ok: true, status: 'unused', days: item.days });
    }

    // ---- 激活卡密（APK 端，绑定设备）----
    if (action === 'activate' && req.method === 'POST') {
      const body = await req.json().catch(() => ({}));
      const key = String(body.key || '').trim().toUpperCase();
      const deviceId = String(body.deviceId || '').trim();
      if (!key) return json(400, { error: '卡密不能为空' });
      if (!deviceId) return json(400, { error: '设备标识不能为空' });
      const keys = await getKeys();
      const item = keys.find(k => k.key === key);
      if (!item) return json(404, { error: '卡密不存在' });
      if (item.disabled) return json(403, { error: '卡密已被禁用' });
      if (item.used) {
        if (item.bindDevice && item.deviceId !== deviceId) return json(403, { error: '卡密已绑定其他设备' });
        const expireAt = item.activatedAt + item.days * 86400000;
        if (now() > expireAt) return json(403, { error: '卡密已到期', expired: true });
        return json(200, { ok: true, status: 'active', expireAt, days: item.days });
      }
      // 首次激活
      item.used = true;
      item.activatedAt = now();
      item.deviceId = deviceId;
      await setKey(item);
      const expireAt = item.activatedAt + item.days * 86400000;
      return json(200, { ok: true, status: 'activated', expireAt, days: item.days });
    }

    // ---- 以下操作需管理员登录 ----
    if (!(await checkAuth(req))) return json(401, { error: '未登录' });

    if (action === 'generate' && req.method === 'POST') {
      const body = await req.json().catch(() => ({}));
      const quantity = Math.min(500, Math.max(1, Number(body.quantity || 1)));
      const days = Math.min(36500, Math.max(1, Number(body.days || 30)));
      const bindDevice = !!body.bindDevice;
      const note = String(body.note || '').slice(0, 120);
      const created = [];
      for (let i = 0; i < quantity; i++) {
        const item = { id: crypto.randomUUID(), key: genKey(), days, bindDevice, deviceId: '', used: false, disabled: false, note, createdAt: now(), activatedAt: 0 };
        await setKey(item);
        created.push(item);
      }
      return json(201, created);
    }

    if (action === 'list' && req.method === 'GET') {
      return json(200, await getKeys());
    }

    if (action === 'disable' && req.method === 'POST') {
      const body = await req.json().catch(() => ({}));
      const keys = await getKeys();
      const item = keys.find(k => k.id === body.id);
      if (!item) return json(404, { error: '卡密不存在' });
      item.disabled = body.disabled !== false;
      await setKey(item);
      return json(200, item);
    }

    if (action === 'delete' && req.method === 'POST') {
      const body = await req.json().catch(() => ({}));
      await delKey(body.id);
      return json(200, { ok: true });
    }

    return json(404, { error: '接口不存在' });
  } catch (e) {
    return json(500, { error: e.message || '服务器错误' });
  }
}

export const GET = handler;
export const POST = handler;
export const OPTIONS = handler;

export const config = { runtime: 'nodejs' };
