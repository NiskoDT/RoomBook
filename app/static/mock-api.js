// Hanya untuk pratinjau lokal (?mock=1). Meniru kontrak API Anggota 3 di memori browser.
(() => {
  const users = {
    admin_lab: { role: 'admin', full_name: 'Admin Laboratorium FIK' },
    mhs_budi: { role: 'user', full_name: 'Budi Santoso' },
  };
  const equipments = [
    { id: 1, code: 'FIK LAB-201', name: 'Laboratorium Rekayasa Perangkat Lunak', category: 'Lab Komputer' },
    { id: 2, code: 'FIK LAB-302', name: 'Laboratorium Jaringan & Cloud', category: 'Lab Komputer' },
    { id: 3, code: 'FIK LAB-401', name: 'Laboratorium Multimedia & IoT', category: 'Lab Khusus' },
  ];
  const bookings = [
    { id: 1, equipment_id: 3, username: 'mhs_budi', start_time: '2026-12-18T08:00', end_time: '2026-12-18T10:00', purpose: 'Praktikum Simulasi Awal', status: 'active' },
  ];
  const pods = ['roombook-web-mock-a', 'roombook-web-mock-b'];
  let me = null, nextId = 2, hits = 0;

  const eqOf = (id) => equipments.find((e) => e.id === id);
  const active = () => bookings.filter((b) => b.status === 'active');
  const view = (b) => ({ ...b, equipment: eqOf(b.equipment_id).code });
  const withStatus = (e) => {
    const mine = active().filter((b) => b.equipment_id === e.id);
    return { ...e, status: mine.length ? 'reserved' : 'available', slots: mine.map((b) => ({ start_time: b.start_time, end_time: b.end_time })) };
  };
  const fail = (status, error) => ({ status, data: { error } });

  function clash(equipment_id, start, end, ignoreId) {
    return active().some((b) => b.id !== ignoreId && b.equipment_id === equipment_id && start < b.end_time && end > b.start_time);
  }

  function route(method, path, body) {
    if (path === '/api/health' || path === '/api/readyz') return { status: 200, data: { status: 'ok' } };
    if (path === '/api/login') {
      const u = users[body.username];
      if (!u || !body.password) return fail(401, 'Username atau kata sandi salah.');
      me = { username: body.username, ...u };
      return { status: 200, data: { user: me } };
    }
    if (path === '/api/logout') { me = null; return { status: 200, data: {} }; }
    if (!me) return fail(401, 'Belum login.');
    if (path === '/api/equipments') return { status: 200, data: { items: equipments.map(withStatus) } };
    if (path === '/api/stats') {
      const used = new Set(active().map((b) => b.equipment_id)).size;
      return { status: 200, data: {
        total_equipment: equipments.length,
        active_bookings: active().length,
        utilization_rate: (used / equipments.length) * 100,
        per_equipment: equipments.map((e) => ({ code: e.code, count: active().filter((b) => b.equipment_id === e.id).length })),
      } };
    }
    if (path === '/api/bookings' && method === 'GET') {
      const mine = me.role === 'admin' ? bookings : bookings.filter((b) => b.username === me.username);
      return { status: 200, data: { items: mine.map(view) } };
    }
    if (path === '/api/bookings' && method === 'POST') {
      if (clash(body.equipment_id, body.start, body.end)) return fail(409, 'Jadwal bertabrakan dengan booking lain pada alat ini.');
      const b = { id: nextId++, equipment_id: body.equipment_id, username: me.username, start_time: body.start, end_time: body.end, purpose: body.purpose, status: 'active' };
      bookings.push(b);
      return { status: 201, data: view(b) };
    }
    const m = path.match(/^\/api\/bookings\/(\d+)$/);
    if (m) {
      const b = bookings.find((x) => x.id === Number(m[1]));
      if (!b || b.status !== 'active') return fail(404, 'Booking tidak ditemukan.');
      if (method === 'PUT') {
        if (b.username !== me.username) return fail(403, 'Hanya pemilik yang bisa mengubah booking.');
        if (clash(body.equipment_id, body.start, body.end, b.id)) return fail(409, 'Jadwal bertabrakan dengan booking lain pada alat ini.');
        Object.assign(b, { equipment_id: body.equipment_id, start_time: body.start, end_time: body.end, purpose: body.purpose });
        return { status: 200, data: view(b) };
      }
      if (method === 'DELETE') {
        if (b.username !== me.username && me.role !== 'admin') return fail(403, 'Booking ini bukan milik Anda.');
        b.status = 'cancelled';
        return { status: 200, data: view(b) };
      }
    }
    return fail(404, 'Endpoint tidak ada.');
  }

  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init = {}) => {
    const path = String(input);
    if (!path.startsWith('/api/')) return realFetch(input, init);
    await new Promise((r) => setTimeout(r, 150));
    const out = route((init.method || 'GET').toUpperCase(), path, init.body ? JSON.parse(init.body) : {});
    out.data.pod = pods[hits++ % pods.length];
    return new Response(JSON.stringify(out.data), { status: out.status, headers: { 'Content-Type': 'application/json' } });
  };
})();
