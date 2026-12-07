// （有）小野塚塗装「現場記録（共有版）」共有API
// KV binding: GENBA_KV
// Data layout:
//   key "data"       -> JSON { seq, sites:[], photos:[meta], estimates:[], items:[] }
//   key "photo:<id>" -> JSON { mimeType, dataBase64 }
// Path: /<token>/sites ... (token = "onozuka-genba-2026")

const TOKEN = "onozuka-genba-2026";

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...corsHeaders() },
  });
}

async function loadData(env) {
  const raw = await env.GENBA_KV.get("data");
  if (raw) {
    try {
      const d = JSON.parse(raw);
      if (d && Array.isArray(d.sites)) return d;
    } catch (e) { /* fall through */ }
  }
  return { seq: 1, sites: [], photos: [], estimates: [], items: [] };
}

async function saveData(env, data) {
  await env.GENBA_KV.put("data", JSON.stringify(data));
}

function photosOf(data, siteId) {
  return data.photos
    .filter((p) => p.siteId === siteId)
    .slice()
    .sort((a, b) => {
      if (a.takenOn !== b.takenOn) return a.takenOn < b.takenOn ? 1 : -1;
      return b.id - a.id;
    });
}

function siteShape(data, row) {
  const ps = photosOf(data, row.id);
  const latest = ps[0];
  return {
    id: row.id,
    name: row.name,
    client_name: row.clientName,
    address: row.address,
    phone: row.phone,
    work_type: row.workType,
    request_date: row.requestDate || "",
    requester_name: row.requesterName || "",
    client_info: row.clientInfo || "",
    source: row.source || "個人",
    status: row.status,
    start_date: row.startDate,
    end_date: row.endDate,
    notes: row.notes,
    photo_count: ps.length,
    latest_photo_url: latest ? "/photos/" + latest.id + "/image" : null,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  };
}

function estimatesOf(data, siteId) {
  return data.estimates
    .filter((e) => e.siteId === siteId)
    .slice()
    .sort((a, b) => {
      if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
      return b.id - a.id;
    })
    .map((e) => ({
      id: e.id,
      title: e.title,
      issued_on: e.issuedOn,
      issuer: e.issuer,
      tax_rate: e.taxRate,
      notes: e.notes,
      items: data.items
        .filter((it) => it.estimateId === e.id)
        .slice()
        .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id)
        .map((it) => ({
          id: it.id,
          name: it.name,
          unit: it.unit,
          quantity: it.quantity,
          unit_price: it.unitPrice,
          sort_order: it.sortOrder,
        })),
    }));
}

function nowIso() {
  return new Date().toISOString();
}

// ============================================================
// v2 store (full-spec records / shared album / estimates / invoices)
// KV key "genba2" -> JSON { seq, records:[], photos:[meta], estimates:[], invoices:[], pinHash }
// Photo bytes: key "gphoto:<id>" -> JSON { mimeType, dataBase64 }
// Backups: key "backup:<ISO>" -> previous genba2 JSON (newest 30 kept)
// ============================================================
async function loadState(env) {
  const raw = await env.GENBA_KV.get("genba2");
  if (raw) {
    try {
      const d = JSON.parse(raw);
      if (d && Array.isArray(d.records)) {
        if (!Array.isArray(d.photos)) d.photos = [];
        if (!Array.isArray(d.estimates)) d.estimates = [];
        if (!Array.isArray(d.invoices)) d.invoices = [];
        if (typeof d.seq !== "number") d.seq = 1;
        return d;
      }
    } catch (e) { /* fall through */ }
  }
  return { seq: 1, records: [], photos: [], estimates: [], invoices: [], pinHash: null };
}

async function saveState(env, state) {
  await env.GENBA_KV.put("genba2", JSON.stringify(state));
}

async function snapshotState(env, state) {
  // Save the pre-change state, keep the newest 30 backups.
  let key = "backup:" + new Date().toISOString();
  const existing = await env.GENBA_KV.get(key);
  if (existing) key = key + "#" + state.seq;
  await env.GENBA_KV.put(key, JSON.stringify(state));
  const listed = await env.GENBA_KV.list({ prefix: "backup:" });
  const names = listed.keys.map((k) => k.name).sort().reverse();
  for (const name of names.slice(30)) {
    await env.GENBA_KV.delete(name);
  }
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function str(v, max) {
  const s = v == null ? "" : String(v);
  return max ? s.slice(0, max) : s;
}

function numOrNull(v) {
  if (v === "" || v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function sanitizeRecord(body, existing) {
  const r = existing || {};
  r.title = str(body.title, 200);
  r.workDate = str(body.workDate, 10);
  r.source = body.source === "企業依頼（不動産屋など）" ? "企業依頼（不動産屋など）" : "個人依頼";
  r.buildingType = ["戸建", "アパート", "マンション"].indexOf(body.buildingType) >= 0 ? body.buildingType : "";
  r.companyName = str(body.companyName, 200);
  r.companyContact = str(body.companyContact, 200);
  r.companyPhone = str(body.companyPhone, 100);
  r.companyInfo = str(body.companyInfo, 2000);
  r.propertyName = str(body.propertyName, 200);
  r.roomNumber = str(body.roomNumber, 100);
  r.tenantName = str(body.tenantName, 200);
  r.tenantPhone = str(body.tenantPhone, 100);
  r.tenantNotes = str(body.tenantNotes, 2000);
  r.customerName = str(body.customerName, 200);
  r.customerPhone = str(body.customerPhone, 100);
  r.customerAddress = str(body.customerAddress, 500);
  r.staff = str(body.staff, 100);
  r.workArea = str(body.workArea, 200);
  r.process = str(body.process, 200);
  r.weather = str(body.weather, 100);
  r.status = ["相談中", "見積り中", "施工中", "完了"].indexOf(body.status) >= 0 ? body.status : "";
  r.startDate = str(body.startDate, 10);
  r.plannedEndDate = str(body.plannedEndDate, 10);
  r.paintMaker = str(body.paintMaker, 200);
  r.paintProduct = str(body.paintProduct, 200);
  r.paintColor = str(body.paintColor, 200);
  r.paintDilution = str(body.paintDilution, 100);
  r.paintAmount = str(body.paintAmount, 100);
  r.memo = str(body.memo, 5000);
  r.beforePhotoId = numOrNull(body.beforePhotoId);
  r.afterPhotoId = numOrNull(body.afterPhotoId);
  if (r.source === "企業依頼（不動産屋など）" && (r.buildingType === "アパート" || r.buildingType === "マンション")) {
    // No customer-info fields for apartment/mansion company jobs.
    r.customerName = ""; r.customerPhone = ""; r.customerAddress = "";
  }
  if (r.source !== "企業依頼（不動産屋など）") {
    r.buildingType = ""; r.companyName = ""; r.companyContact = ""; r.companyPhone = "";
    r.companyInfo = ""; r.propertyName = ""; r.roomNumber = "";
    r.tenantName = ""; r.tenantPhone = ""; r.tenantNotes = "";
  }
  return r;
}

function sanitizeDoc(body, existing, isInvoice) {
  const d = existing || {};
  d.addressee = str(body.addressee, 200);
  d.title = str(body.title, 300);
  d.issuedOn = str(body.issuedOn, 10);
  d.notes = str(body.notes, 2000);
  if (isInvoice) {
    d.dueOn = str(body.dueOn, 10);
    const b = body.bank || {};
    d.bank = {
      bankName: str(b.bankName, 200),
      branch: str(b.branch, 200),
      accountType: str(b.accountType, 50),
      accountNumber: str(b.accountNumber, 100),
      accountName: str(b.accountName, 200),
    };
  }
  d.items = (Array.isArray(body.items) ? body.items : []).slice(0, 100).map((it) => ({
    name: str(it && it.name, 300),
    quantity: it && it.quantity !== "" && it.quantity != null && Number.isFinite(Number(it.quantity)) ? Number(it.quantity) : 0,
    unit: str(it && it.unit, 50) || "式",
    unitPrice: it && it.unitPrice !== "" && it.unitPrice != null && Number.isFinite(Number(it.unitPrice)) ? Number(it.unitPrice) : 0,
  }));
  return d;
}

function b64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }
    const url = new URL(request.url);
    const parts = url.pathname.split("/").filter((s) => s !== "");
    if (parts.length < 1 || parts[0] !== TOKEN) {
      return json({ error: "not found" }, 404);
    }
    const seg = parts.slice(1);
    const method = request.method;

    // GET /photos/:id/image  (image bytes; used as <img src>)
    if (method === "GET" && seg.length === 3 && seg[0] === "photos" && seg[2] === "image") {
      const raw = await env.GENBA_KV.get("photo:" + seg[1]);
      if (!raw) return new Response("not found", { status: 404, headers: corsHeaders() });
      let rec;
      try { rec = JSON.parse(raw); } catch (e) { return new Response("bad data", { status: 500, headers: corsHeaders() }); }
      return new Response(b64ToBytes(rec.dataBase64), {
        status: 200,
        headers: {
          "Content-Type": rec.mimeType || "image/jpeg",
          "Cache-Control": "public, max-age=86400",
          ...corsHeaders(),
        },
      });
    }

    // GET /records/:id/photos/:i/image  (record photo bytes)
    if (method === "GET" && seg.length === 5 && seg[0] === "records" && seg[2] === "photos" && seg[4] === "image") {
      const raw = await env.GENBA_KV.get("rec:" + seg[1] + ":photo:" + seg[3]);
      if (!raw) return new Response("not found", { status: 404, headers: corsHeaders() });
      let rec;
      try { rec = JSON.parse(raw); } catch (e) { return new Response("bad data", { status: 500, headers: corsHeaders() }); }
      return new Response(b64ToBytes(rec.dataBase64), {
        status: 200,
        headers: {
          "Content-Type": rec.mimeType || "image/jpeg",
          "Cache-Control": "public, max-age=86400",
          ...corsHeaders(),
        },
      });
    }

    // ----- simple construction records (generic store) -----
    // KV key "records" -> JSON { seq, records: [] }; photo bytes under "rec:<id>:photo:<i>"
    if (seg.length >= 1 && seg[0] === "records") {
      const rawR = await env.GENBA_KV.get("records");
      let store = { seq: 1, records: [] };
      if (rawR) {
        try {
          const d = JSON.parse(rawR);
          if (d && Array.isArray(d.records)) store = d;
        } catch (e) { /* fall through */ }
      }
      const saveRecords = async () => {
        await env.GENBA_KV.put("records", JSON.stringify(store));
      };
      const rbody = method === "POST" || method === "PUT"
        ? await request.json().catch(() => ({}))
        : {};
      const shape = (r) => {
        const out = Object.assign({}, r);
        out.photos = (r.photos || []).map((p, i) => ({
          stage: p.stage || "",
          url: "/records/" + r.id + "/photos/" + i + "/image",
        }));
        return out;
      };
      if (seg.length === 1 && method === "GET") {
        const rows = store.records.slice().sort((a, b) => b.id - a.id);
        return json({ records: rows.map(shape) });
      }
      if (seg.length === 1 && method === "POST") {
        const id = store.seq++;
        const rec = Object.assign({}, rbody);
        const photosIn = Array.isArray(rec.photos) ? rec.photos : [];
        rec.id = id;
        rec.createdAt = nowIso();
        rec.photos = photosIn.map((p) => ({ stage: p.stage || "", mimeType: p.mimeType || "image/jpeg" }));
        store.records.push(rec);
        for (let i = 0; i < photosIn.length; i++) {
          if (photosIn[i] && photosIn[i].dataBase64) {
            await env.GENBA_KV.put("rec:" + id + ":photo:" + i, JSON.stringify({
              mimeType: photosIn[i].mimeType || "image/jpeg",
              dataBase64: photosIn[i].dataBase64,
            }));
          }
        }
        await saveRecords();
        return json({ id });
      }
      if (seg.length === 2 && method === "DELETE") {
        const id = Number(seg[1]);
        const rec = store.records.find((r) => r.id === id);
        if (rec) {
          for (let i = 0; i < (rec.photos || []).length; i++) {
            await env.GENBA_KV.delete("rec:" + id + ":photo:" + i);
          }
          store.records = store.records.filter((r) => r.id !== id);
          await saveRecords();
        }
        return json({ ok: true });
      }
      return json({ error: "not found" }, 404);
    }

    // ================= v2 API =================
    if (seg[0] === "records2" || seg[0] === "photos2" || seg[0] === "estimates2" ||
        seg[0] === "invoices2" || seg[0] === "gpin" || seg[0] === "backups") {
      const state = await loadState(env);
      const vbody = method === "POST" || method === "PUT"
        ? await request.json().catch(() => ({}))
        : {};

      // ----- backups (read-only from the API; restore is done by Muse) -----
      if (seg[0] === "backups") {
        if (method === "GET" && seg.length === 1) {
          const listed = await env.GENBA_KV.list({ prefix: "backup:" });
          const names = listed.keys.map((k) => k.name.replace(/^backup:/, "")).sort().reverse();
          return json({ backups: names });
        }
        if (method === "GET" && seg.length === 2) {
          const raw = await env.GENBA_KV.get("backup:" + decodeURIComponent(seg[1]));
          if (!raw) return json({ error: "バックアップが見つかりませんでした" }, 404);
          return new Response(raw, { status: 200, headers: { "Content-Type": "application/json", ...corsHeaders() } });
        }
        return json({ error: "not found" }, 404);
      }

      // ----- document PIN (server-side verified) -----
      if (seg[0] === "gpin") {
        if (method === "GET" && seg.length === 1) {
          return json({ set: !!state.pinHash });
        }
        if (method === "PUT" && seg.length === 1) {
          const pin = str(vbody.pin, 20);
          if (!/^\d{4,8}$/.test(pin)) return json({ error: "合言葉は数字4〜8桁で入力してください" }, 400);
          if (state.pinHash) {
            const cur = await sha256Hex(str(vbody.currentPin, 20));
            if (cur !== state.pinHash) return json({ error: "現在の合言葉が違います" }, 403);
          }
          state.pinHash = await sha256Hex(pin);
          await saveState(env, state);
          return json({ ok: true });
        }
        if (method === "POST" && seg.length === 2 && seg[1] === "verify") {
          if (!state.pinHash) return json({ ok: false, set: false });
          const h = await sha256Hex(str(vbody.pin, 20));
          return json({ ok: h === state.pinHash, set: true });
        }
        return json({ error: "not found" }, 404);
      }

      const pinOk = async () => {
        if (!state.pinHash) return false;
        const pin = request.headers.get("X-Genba-Pin") || "";
        return (await sha256Hex(pin)) === state.pinHash;
      };

      // ----- shared album photo image -----
      if (seg[0] === "photos2" && method === "GET" && seg.length === 3 && seg[2] === "image") {
        const raw = await env.GENBA_KV.get("gphoto:" + seg[1]);
        if (!raw) return new Response("not found", { status: 404, headers: corsHeaders() });
        let rec;
        try { rec = JSON.parse(raw); } catch (e) { return new Response("bad data", { status: 500, headers: corsHeaders() }); }
        return new Response(b64ToBytes(rec.dataBase64), {
          status: 200,
          headers: { "Content-Type": rec.mimeType || "image/jpeg", "Cache-Control": "public, max-age=86400", ...corsHeaders() },
        });
      }

      // ----- records -----
      if (seg[0] === "records2") {
        if (seg.length === 1 && method === "GET") {
          const rows = state.records.slice().sort((a, b) => b.id - a.id);
          return json({ records: rows });
        }
        if (seg.length === 1 && method === "POST") {
          await snapshotState(env, state);
          const id = state.seq++;
          const now = nowIso();
          const rec = sanitizeRecord(vbody, {});
          rec.id = id; rec.createdAt = now; rec.updatedAt = now;
          state.records.push(rec);
          await saveState(env, state);
          return json({ id });
        }
        if (seg.length === 2) {
          const id = Number(seg[1]);
          const rec = state.records.find((r) => r.id === id);
          if (method === "PUT") {
            if (!rec) return json({ error: "記録が見つかりませんでした" }, 404);
            await snapshotState(env, state);
            sanitizeRecord(vbody, rec);
            rec.updatedAt = nowIso();
            await saveState(env, state);
            return json({ ok: true });
          }
          if (method === "DELETE") {
            if (!rec) return json({ ok: true });
            await snapshotState(env, state);
            const ownedPhotoIds = state.photos.filter((p) => p.recordId === id).map((p) => p.id);
            state.photos = state.photos.filter((p) => p.recordId !== id);
            state.estimates = state.estimates.filter((e) => e.recordId !== id);
            state.invoices = state.invoices.filter((e) => e.recordId !== id);
            state.records = state.records.filter((r) => r.id !== id);
            for (const r of state.records) {
              if (ownedPhotoIds.indexOf(r.beforePhotoId) >= 0) r.beforePhotoId = null;
              if (ownedPhotoIds.indexOf(r.afterPhotoId) >= 0) r.afterPhotoId = null;
            }
            await saveState(env, state);
            for (const pid of ownedPhotoIds) await env.GENBA_KV.delete("gphoto:" + pid);
            return json({ ok: true });
          }
        }
        return json({ error: "not found" }, 404);
      }

      // ----- photos (one shared album) -----
      if (seg[0] === "photos2") {
        if (seg.length === 1 && method === "GET") {
          const rows = state.photos.slice().sort((a, b) => a.id - b.id).map((p) => ({
            id: p.id, recordId: p.recordId, stage: p.stage, comment: p.comment,
            createdAt: p.createdAt, url: "/photos2/" + p.id + "/image",
          }));
          return json({ photos: rows });
        }
        if (seg.length === 1 && method === "POST") {
          const allowed = ["image/jpeg", "image/png", "image/webp"];
          if (!vbody.image || allowed.indexOf(vbody.image.mimeType) === -1 || !vbody.image.dataBase64) {
            return json({ error: "対応していない画像形式です（JPEG / PNG / WebP のみ）" }, 400);
          }
          const recordId = Number(vbody.recordId);
          if (!state.records.some((r) => r.id === recordId)) {
            return json({ error: "記録が見つかりませんでした" }, 404);
          }
          await snapshotState(env, state);
          const id = state.seq++;
          state.photos.push({
            id, recordId,
            stage: str(vbody.stage, 100),
            comment: str(vbody.comment, 2000),
            mimeType: vbody.image.mimeType,
            createdAt: nowIso(),
          });
          await env.GENBA_KV.put("gphoto:" + id, JSON.stringify({
            mimeType: vbody.image.mimeType, dataBase64: vbody.image.dataBase64,
          }));
          await saveState(env, state);
          return json({ id });
        }
        if (seg.length === 2) {
          const id = Number(seg[1]);
          const p = state.photos.find((x) => x.id === id);
          if (method === "PUT") {
            if (!p) return json({ error: "写真が見つかりませんでした" }, 404);
            await snapshotState(env, state);
            p.stage = str(vbody.stage, 100);
            p.comment = str(vbody.comment, 2000);
            await saveState(env, state);
            return json({ ok: true });
          }
          if (method === "DELETE") {
            if (!p) return json({ ok: true });
            await snapshotState(env, state);
            state.photos = state.photos.filter((x) => x.id !== id);
            for (const r of state.records) {
              if (r.beforePhotoId === id) r.beforePhotoId = null;
              if (r.afterPhotoId === id) r.afterPhotoId = null;
            }
            await saveState(env, state);
            await env.GENBA_KV.delete("gphoto:" + id);
            return json({ ok: true });
          }
        }
        return json({ error: "not found" }, 404);
      }

      // ----- estimates / invoices (PIN required) -----
      if (seg[0] === "estimates2" || seg[0] === "invoices2") {
        const isInvoice = seg[0] === "invoices2";
        const coll = isInvoice ? state.invoices : state.estimates;
        if (!(await pinOk())) {
          return json({ error: state.pinHash ? "合言葉が違います" : "合言葉が未設定です", pinSet: !!state.pinHash }, 401);
        }
        if (seg.length === 1 && method === "GET") {
          const rid = url.searchParams.get("recordId");
          const rows = coll
            .filter((d) => rid == null || d.recordId === Number(rid))
            .slice()
            .sort((a, b) => b.id - a.id);
          return json(isInvoice ? { invoices: rows } : { estimates: rows });
        }
        if (seg.length === 1 && method === "POST") {
          const recordId = Number(vbody.recordId);
          if (!state.records.some((r) => r.id === recordId)) {
            return json({ error: "記録が見つかりませんでした" }, 404);
          }
          await snapshotState(env, state);
          const id = state.seq++;
          const now = nowIso();
          const doc = sanitizeDoc(vbody, {}, isInvoice);
          doc.id = id; doc.recordId = recordId; doc.createdAt = now; doc.updatedAt = now;
          coll.push(doc);
          await saveState(env, state);
          return json({ id });
        }
        if (seg.length === 2) {
          const id = Number(seg[1]);
          const doc = coll.find((d) => d.id === id);
          if (method === "PUT") {
            if (!doc) return json({ error: "書面が見つかりませんでした" }, 404);
            await snapshotState(env, state);
            sanitizeDoc(vbody, doc, isInvoice);
            doc.updatedAt = nowIso();
            await saveState(env, state);
            return json({ ok: true });
          }
          if (method === "DELETE") {
            if (!doc) return json({ ok: true });
            await snapshotState(env, state);
            const idx = coll.indexOf(doc);
            if (idx >= 0) coll.splice(idx, 1);
            await saveState(env, state);
            return json({ ok: true });
          }
        }
        return json({ error: "not found" }, 404);
      }

      return json({ error: "not found" }, 404);
    }
    // ================= /v2 API =================

    const data = await loadData(env);
    const body = method === "POST" || method === "PUT"
      ? await request.json().catch(() => ({}))
      : {};

    // ----- estimate PIN (shared across devices) -----
    if (seg.length === 1 && seg[0] === "pin") {
      if (method === "GET") {
        return json({ pinHash: data.pinHash || null });
      }
      if (method === "PUT") {
        data.pinHash = typeof body.pinHash === "string" && body.pinHash ? body.pinHash : null;
        await saveData(env, data);
        return json({ ok: true });
      }
      return json({ error: "not found" }, 404);
    }

    // ----- sites -----
    if (seg.length === 1 && seg[0] === "sites") {
      if (method === "GET") {
        const rows = data.sites.slice().sort((a, b) => {
          if (a.updatedAt !== b.updatedAt) return a.updatedAt < b.updatedAt ? 1 : -1;
          return b.id - a.id;
        });
        return json({ sites: rows.map((r) => siteShape(data, r)) });
      }
      if (method === "POST") {
        const id = data.seq++;
        const now = nowIso();
        data.sites.push({
          id,
          name: body.name,
          clientName: body.client_name || "",
          address: body.address || "",
          phone: body.phone || "",
          workType: body.work_type || "",
          requestDate: body.request_date || "",
          requesterName: body.requester_name || "",
          clientInfo: body.client_info || "",
          source: body.source || "個人",
          status: body.status || "相談中",
          startDate: body.start_date || null,
          endDate: body.end_date || null,
          notes: body.notes || "",
          createdAt: now,
          updatedAt: now,
        });
        await saveData(env, data);
        return json({ id });
      }
    }

    if (seg.length === 2 && seg[0] === "sites") {
      const id = Number(seg[1]);
      const row = data.sites.find((s) => s.id === id);
      if (method === "GET") {
        if (!row) return json({ error: "現場が見つかりませんでした" }, 404);
        return json({
          site: siteShape(data, row),
          photos: photosOf(data, id).map((p) => ({
            id: p.id,
            url: "/photos/" + p.id + "/image",
            taken_on: p.takenOn,
            stage: p.stage,
            comment: p.comment,
            recorder: p.recorder,
          })),
          estimates: estimatesOf(data, id),
        });
      }
      if (method === "PUT") {
        if (!row) return json({ error: "現場が見つかりませんでした" }, 404);
        row.name = body.name;
        row.clientName = body.client_name;
        row.address = body.address;
        row.phone = body.phone;
        row.workType = body.work_type;
        row.requestDate = body.request_date || "";
        row.requesterName = body.requester_name || "";
        row.clientInfo = body.client_info || "";
        row.source = body.source || "個人";
        row.status = body.status;
        row.startDate = body.start_date || null;
        row.endDate = body.end_date || null;
        row.notes = body.notes;
        row.updatedAt = nowIso();
        await saveData(env, data);
        return json({ ok: true });
      }
      if (method === "DELETE") {
        const estIds = data.estimates.filter((e) => e.siteId === id).map((e) => e.id);
        const photoIds = data.photos.filter((p) => p.siteId === id).map((p) => p.id);
        data.items = data.items.filter((it) => estIds.indexOf(it.estimateId) === -1);
        data.estimates = data.estimates.filter((e) => e.siteId !== id);
        data.photos = data.photos.filter((p) => p.siteId !== id);
        data.sites = data.sites.filter((s) => s.id !== id);
        await saveData(env, data);
        for (const pid of photoIds) await env.GENBA_KV.delete("photo:" + pid);
        return json({ ok: true });
      }
    }

    // ----- photos -----
    if (seg.length === 3 && seg[0] === "sites" && seg[2] === "photos" && method === "POST") {
      const siteId = Number(seg[1]);
      const site = data.sites.find((s) => s.id === siteId);
      if (!site) return json({ error: "現場が見つかりませんでした" }, 404);
      const allowed = ["image/jpeg", "image/png", "image/webp"];
      if (!body.image || allowed.indexOf(body.image.mimeType) === -1) {
        return json({ error: "対応していない画像形式です（JPEG / PNG / WebP のみ）" }, 400);
      }
      const id = data.seq++;
      data.photos.push({
        id,
        siteId,
        mimeType: body.image.mimeType,
        takenOn: body.taken_on,
        stage: body.stage,
        comment: body.comment || "",
        recorder: body.recorder || "",
        createdAt: nowIso(),
      });
      site.updatedAt = nowIso();
      await env.GENBA_KV.put("photo:" + id, JSON.stringify({
        mimeType: body.image.mimeType,
        dataBase64: body.image.dataBase64,
      }));
      await saveData(env, data);
      return json({ id });
    }

    if (seg.length === 2 && seg[0] === "photos") {
      const id = Number(seg[1]);
      const p = data.photos.find((x) => x.id === id);
      if (method === "PUT") {
        if (!p) return json({ error: "写真が見つかりませんでした" }, 404);
        p.takenOn = body.taken_on;
        p.stage = body.stage;
        p.comment = body.comment;
        p.recorder = body.recorder;
        await saveData(env, data);
        return json({ ok: true });
      }
      if (method === "DELETE") {
        data.photos = data.photos.filter((x) => x.id !== id);
        await saveData(env, data);
        await env.GENBA_KV.delete("photo:" + id);
        return json({ ok: true });
      }
    }

    // ----- estimates -----
    if (seg.length === 3 && seg[0] === "sites" && seg[2] === "estimates" && method === "POST") {
      const siteId = Number(seg[1]);
      const site = data.sites.find((s) => s.id === siteId);
      if (!site) return json({ error: "現場が見つかりませんでした" }, 404);
      const id = data.seq++;
      const now = nowIso();
      data.estimates.push({
        id,
        siteId,
        title: body.title || "",
        issuedOn: body.issued_on || null,
        issuer: body.issuer || "",
        taxRate: body.tax_rate == null ? 10 : body.tax_rate,
        notes: body.notes || "",
        createdAt: now,
        updatedAt: now,
      });
      await saveData(env, data);
      return json({ id });
    }

    if (seg.length === 2 && seg[0] === "estimates") {
      const id = Number(seg[1]);
      const e = data.estimates.find((x) => x.id === id);
      if (method === "PUT") {
        if (!e) return json({ error: "見積りが見つかりませんでした" }, 404);
        e.title = body.title;
        e.issuedOn = body.issued_on || null;
        e.issuer = body.issuer;
        e.taxRate = body.tax_rate;
        e.notes = body.notes;
        e.updatedAt = nowIso();
        await saveData(env, data);
        return json({ ok: true });
      }
      if (method === "DELETE") {
        data.items = data.items.filter((it) => it.estimateId !== id);
        data.estimates = data.estimates.filter((x) => x.id !== id);
        await saveData(env, data);
        return json({ ok: true });
      }
    }

    // ----- estimate items -----
    if (seg.length === 3 && seg[0] === "estimates" && seg[2] === "items" && method === "POST") {
      const estId = Number(seg[1]);
      const est = data.estimates.find((x) => x.id === estId);
      if (!est) return json({ error: "見積りが見つかりませんでした" }, 404);
      const id = data.seq++;
      const count = data.items.filter((it) => it.estimateId === estId).length;
      data.items.push({
        id,
        estimateId: estId,
        name: body.name || "",
        unit: body.unit || "式",
        quantity: Number(body.quantity) || 0,
        unitPrice: Number(body.unit_price) || 0,
        sortOrder: body.sort_order == null ? count : body.sort_order,
      });
      await saveData(env, data);
      return json({ id });
    }

    if (seg.length === 2 && seg[0] === "items") {
      const id = Number(seg[1]);
      const it = data.items.find((x) => x.id === id);
      if (method === "PUT") {
        if (!it) return json({ error: "明細が見つかりませんでした" }, 404);
        it.name = body.name;
        it.unit = body.unit || "式";
        it.quantity = Number(body.quantity) || 0;
        it.unitPrice = Number(body.unit_price) || 0;
        if (body.sort_order != null) it.sortOrder = body.sort_order;
        await saveData(env, data);
        return json({ ok: true });
      }
      if (method === "DELETE") {
        data.items = data.items.filter((x) => x.id !== id);
        await saveData(env, data);
        return json({ ok: true });
      }
    }

    return json({ error: "not found" }, 404);
  },
};
