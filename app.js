/* تسجيل عملاء صيانة المحمول — صفحة واحدة، بيانات محفوظة على الجهاز */
(function () {
    'use strict';

    var APP_VER = 'v48';   /* shown on screen so the phone can be checked against the live version */
    var LS_T = 'repair.tickets.v1';
    var LS_S = 'repair.settings.v1';
    var FONT = '"SF Arabic","Geeza Pro","Noto Naskh Arabic","Segoe UI",Tahoma,Arial,sans-serif';

    /* أزرار العطل السريعة - عدّل القايمة دي بس لو عايز تغيّر الأزرار */
    var CHIPS = ['فاصل بور', 'شحن', 'صوت', 'شبكة', 'بوردة', 'معالج', 'شاشة', 'باغة', 'بطارية', 'سوكت شحن', 'أسبيكر', 'مايك', 'مياه', 'ظهر', 'هاوسنج', 'كاميرا'];

    var SIZES = {
        '50x30': { w: 50, h: 30, label: '50 × 30 مم' },
        '40x30': { w: 40, h: 30, label: '40 × 30 مم' },
        '40x20': { w: 40, h: 20, label: '40 × 20 مم' },
        '50x70': { w: 50, h: 70, label: '50 × 70 مم' }
    };

    /* the shop's calibrated print point: the numbers on screen are read from here.
       displayed 0 / 0 / 100 means "print exactly like the calibrated sticker" */
    var CAL_X = 0, CAL_Y = 10, CAL_FONT = 80;
    var DEFAULTS = { shop: 'صيانة المحمول', shopPhone: '', size: '40x20', density: 3, task: 'auto', labelType: 1, direction: 'top', next: 1, offX: 0, offY: 0, fontScale: 100, cal: 2 };

    var state = {
        tickets: [],
        settings: assign({}, DEFAULTS),
        tab: 'new',
        editing: null,
        query: '',
        storage: true
    };

    var ble = { client: null, connected: false, name: '', progress: null };
    var sheetTicket = null;
    var say = null;   /* where status lines go: the label sheet by default, the offset card for the test frame */

    /* ---------- helpers ---------- */

    function assign(t, s) { for (var k in s) { if (Object.prototype.hasOwnProperty.call(s, k)) t[k] = s[k]; } return t; }
    function $(sel) { return document.querySelector(sel); }
    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }
    function pad3(n) { return String(n).padStart(3, '0'); }

    function findTicket(no) {
        var n = Number(no);
        for (var i = 0; i < state.tickets.length; i++) {
            if (Number(state.tickets[i].no) === n) return state.tickets[i];
        }
        return null;
    }
    function tno(n) { return '#' + pad3(n); }

    function money(cost) {
        var n = Number(String(cost || '').replace(/[^\d.]/g, ''));
        if (!String(cost || '').trim() || !isFinite(n) || n <= 0) return '—';
        return n.toLocaleString('en-US') + ' ج.م';
    }

    function dparts(ts) {
        var d = new Date(ts);
        var h = d.getHours();
        var ap = h < 12 ? 'ص' : 'م';
        var h12 = h % 12; if (h12 === 0) h12 = 12;
        return {
            date: d.getDate() + '/' + (d.getMonth() + 1) + '/' + d.getFullYear(),
            short: d.getDate() + '/' + (d.getMonth() + 1),
            time: h12 + ':' + String(d.getMinutes()).padStart(2, '0') + ' ' + ap
        };
    }

    function todayLine() {
        var d = new Date();
        var days = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
        var months = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
        return days[d.getDay()] + ' ' + d.getDate() + ' ' + months[d.getMonth()];
    }

    /* ---------- storage ---------- */

    function load() {
        try {
            var t = localStorage.getItem(LS_T);
            if (t) state.tickets = JSON.parse(t) || [];
            var s = localStorage.getItem(LS_S);
            if (s) {
                var saved = JSON.parse(s) || {};
                assign(state.settings, saved);
                if (saved.cal !== 2) {
                    /* older saves stored the absolute values: rebase them on the calibrated point */
                    state.settings.offX = clampOff((Number(saved.offX) || 0) - CAL_X);
                    state.settings.offY = clampOff((Number(saved.offY) || 0) - CAL_Y);
                    state.settings.fontScale = clampFont(Math.round((Number(saved.fontScale) || CAL_FONT) / CAL_FONT * 100));
                    state.settings.cal = 2;
                    persistSettings();
                }
            }
        } catch (e) {
            state.storage = false;
        }
        if (!Array.isArray(state.tickets)) state.tickets = [];
    }

    function persistTickets() {
        try { localStorage.setItem(LS_T, JSON.stringify(state.tickets)); } catch (e) { state.storage = false; }
    }

    function persistSettings() {
        try { localStorage.setItem(LS_S, JSON.stringify(state.settings)); } catch (e) { state.storage = false; }
    }

    function nextNumber() {
        var max = 0;
        for (var i = 0; i < state.tickets.length; i++) if (state.tickets[i].no > max) max = state.tickets[i].no;
        var n = Math.max(Number(state.settings.next) || 1, max + 1);
        state.settings.next = n + 1;
        persistSettings();
        return n;
    }

    /* ---------- label rendering ---------- */

    function fitFont(ctx, text, maxW, px, weight) {
        var size = px;
        while (size > 6) {
            ctx.font = weight + ' ' + size + 'px ' + FONT;
            if (ctx.measureText(text).width <= maxW) break;
            size -= 1;
        }
        return size;
    }

    /* one line that never shrinks below a readable size: it shrinks to the floor, then ends
       with an ellipsis, so a long name or a long fault stays legible instead of turning into a hairline */
    function fitLine(ctx, text, maxW, px, weight, minPx) {
        var full = String(text || '');
        var size = fitFont(ctx, full, maxW, px, weight);
        var floor = Math.max(7, Math.round(minPx));
        var out = full;
        if (size < floor) {
            size = floor;
            ctx.font = weight + ' ' + size + 'px ' + FONT;
            while (out.length > 1 && ctx.measureText(out + '\u2026').width > maxW) out = out.slice(0, -1);
            if (out.length < full.length) out = out.replace(/[\s\u0640]+$/, '') + '\u2026';
        }
        ctx.font = weight + ' ' + size + 'px ' + FONT;
        return out;
    }

    function wrapTwo(ctx, text, maxW, px, weight) {
        var words = String(text || '').trim().split(/\s+/).filter(Boolean);
        if (!words.length) return [];
        var lines = [''];
        for (var i = 0; i < words.length; i++) {
            var probe = (lines[lines.length - 1] ? lines[lines.length - 1] + ' ' : '') + words[i];
            ctx.font = weight + ' ' + px + 'px ' + FONT;
            if (ctx.measureText(probe).width <= maxW || lines[lines.length - 1] === '') {
                lines[lines.length - 1] = probe;
            } else if (lines.length < 2) {
                lines.push(words[i]);
            } else {
                var last = lines[1];
                while (last.length > 2 && ctx.measureText(last + '…').width > maxW) last = last.slice(0, -1);
                lines[1] = last + '…';
                break;
            }
        }
        return lines;
    }

    function labelCanvas(t, settings) {
        var size = SIZES[settings.size] || SIZES['50x30'];
        var W = Math.round(size.w * 8);   /* 203 dpi = 8 dots per mm */
        var H = Math.round(size.h * 8);
        var c = document.createElement('canvas');
        c.width = W; c.height = H;
        var ctx = c.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, W, H);
        ctx.fillStyle = '#000';
        ctx.textBaseline = 'alphabetic';
        ctx.direction = 'rtl';

        var pad = Math.max(5, Math.round(W * 0.032));
        var inset = Math.max(3, Math.round(W * 0.014));  /* extra margin so Arabic glyph overhang never touches the edge */
        var right = W - pad - inset;
        var inner = W - pad * 2 - inset;
        var left = pad + inset;                          /* ticket + date start here, with a real margin */

        /* sizes follow the label height, so a 40x20 label uses its space instead of shrinking everything */
        /* font scale from the settings card: 100% draws exactly the sizes below */
        var kf = effFont(settings) / 100;
        var sz = function (base) { return kf === 1 ? base : Math.max(6, Math.round(base * kf)); };
        var fTop = sz(Math.max(12, Math.round(H * 0.125)));   /* header row: ticket + date/time, one size */

        /* the fault reads like the rest of the label: same size as the phone line,
           regular weight, one line - it just sits in the middle of the flow */
        var faultText = String(t.fault || '').trim();
        var fName = sz(Math.max(12, Math.round(H * 0.195)));
        var fPhone = sz(Math.max(9, Math.round(H * 0.135)));
        var fFault = fPhone;
        var fCost = sz(Math.max(10, Math.round(H * 0.170)));

        var yShop = Math.round(H * 0.128);
        var yRule = Math.round(H * 0.190);   /* room between the header, the rule and the name */
        var yName = Math.round(H * 0.390);
        var yPhone = Math.round(H * 0.535);
        var yFault = Math.round(H * 0.690);
        var yBottom = Math.round(H * 0.870);   /* keeps the price clear of the bottom paper edge */

        /* header row: ticket number on the left, date + time on the right.
           Both get the same size and weight, and the row only shrinks if the two would
           otherwise touch - a real gap is always kept between them. */
        var dp = dparts(t.ts || Date.now());
        var dateText = dp.date + '   \u00b7   ' + dp.time;   /* extra space around the dot so date and time breathe */
        var tickText = tno(t.no);
        var hGap = Math.round(inner * 0.10);
        var hAvail = (right - left) - hGap;
        var hSize = fTop;
        var hFont = function (s) { ctx.font = '700 ' + s + 'px ' + FONT; };
        hFont(hSize);
        while (hSize > 8 && ctx.measureText(tickText).width + ctx.measureText(dateText).width > hAvail) {
            hSize -= 1;
            hFont(hSize);
        }
        ctx.direction = 'ltr';
        ctx.textAlign = 'left';
        ctx.fillText(tickText, left, yShop);
        ctx.textAlign = 'right';
        ctx.fillText(dateText, right, yShop);

        /* rule */
        ctx.fillRect(left, yRule, right - left, Math.max(1, Math.round(H * 0.009)));

        /* customer name */
        ctx.direction = 'rtl';
        ctx.textAlign = 'right';
        ctx.fillText(fitLine(ctx, t.name || '—', inner, fName, '700', Math.round(fName * 0.62)), right, yName);

        /* phone */
        ctx.direction = 'rtl';
        ctx.textAlign = 'right';
        fitFont(ctx, t.phone || '', inner * 0.78, fPhone, '400');
        ctx.fillText(t.phone || '', right, yPhone);

        /* fault - one line, same size and weight as the rest of the rows */
        ctx.direction = 'rtl';
        ctx.textAlign = 'right';
        ctx.fillText(fitLine(ctx, faultText, inner, fFault, '400', Math.round(fFault * 0.62)), right, yFault);

        /* cost, right of the bottom row */
        var costText = money(t.cost);
        if (costText !== '\u2014') {     /* no price: leave the row empty instead of printing a dash */
            ctx.direction = 'rtl';
            ctx.textAlign = 'right';
            fitFont(ctx, costText, inner * 0.45, fCost, '700');
            ctx.fillText(costText, right, yBottom);
        }

        /* bottom row: the price only */

        return c;
    }

    /* ---------- print offset (registration nudge) ---------- */

    var OFF_MAX = 40;   /* 40 dots = 5 mm each way; 8 dots = 1 mm at 203 dpi */

    function clampOff(v) {
        v = Math.round(Number(v) || 0);
        if (v > OFF_MAX) v = OFF_MAX;
        if (v < -OFF_MAX) v = -OFF_MAX;
        return v;
    }

    var FONT_MIN = 70, FONT_MAX = 130;

    function clampFont(v) {
        v = Math.round(Number(v) || 100);
        if (v < FONT_MIN) v = FONT_MIN;
        if (v > FONT_MAX) v = FONT_MAX;
        return v;
    }

    /* the label is drawn exactly as before; the offset only moves the whole drawing on the paper */
    function shifted(canvas, settings) {
        var ox = effX(settings), oy = effY(settings);
        if (!ox && !oy) return canvas;
        var c = document.createElement('canvas');
        c.width = canvas.width; c.height = canvas.height;
        var ctx = c.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(canvas, ox, oy);
        return c;
    }

    /* the drawing uses the calibrated point plus whatever the shop dialled in */
    function effX(settings) { return clampOff(CAL_X + (Number(settings.offX) || 0)); }
    function effY(settings) { return clampOff(CAL_Y + (Number(settings.offY) || 0)); }
    function effFont(settings) { return Math.round(CAL_FONT * clampFont(settings.fontScale) / 100); }

    function labelForPrint(t, settings) {
        return shifted(labelCanvas(t, settings), settings);
    }

    function frameForPrint() {
        return shifted(frameCanvas(state.settings), state.settings);
    }

    /* calibration frame: a 1 mm border inside the paper edge, a centre cross, and the numbers in use */
    function frameCanvas(settings) {
        var size = SIZES[settings.size] || SIZES['50x30'];
        var W = Math.round(size.w * 8), H = Math.round(size.h * 8);
        var c = document.createElement('canvas');
        c.width = W; c.height = H;
        var ctx = c.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, W, H);
        ctx.fillStyle = '#000';

        var m = 8;                                     /* 1 mm in from the paper edge */
        var lw = Math.max(2, Math.round(H * 0.022));
        ctx.fillRect(m, m, W - m * 2, lw);
        ctx.fillRect(m, H - m - lw, W - m * 2, lw);
        ctx.fillRect(m, m, lw, H - m * 2);
        ctx.fillRect(W - m - lw, m, lw, H - m * 2);

        ctx.fillRect(Math.round(W / 2) - 1, m, 2, H - m * 2);
        ctx.fillRect(m, Math.round(H / 2) - 1, W - m * 2, 2);

        var txt = size.w + '\u00d7' + size.h + '  X ' + clampOff(settings.offX) + '  Y ' + clampOff(settings.offY) + '  F ' + clampFont(settings.fontScale);
        var fs = Math.max(10, Math.round(H * 0.15));
        ctx.font = '700 ' + fs + 'px ' + FONT;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.direction = 'ltr';
        var tw = ctx.measureText(txt).width;
        ctx.fillStyle = '#fff';
        ctx.fillRect(Math.round(W / 2 - tw / 2) - 6, Math.round(H * 0.5 - fs * 0.9), Math.round(tw) + 12, Math.round(fs * 1.8));
        ctx.fillStyle = '#000';
        ctx.fillText(txt, Math.round(W / 2), Math.round(H * 0.5));
        return c;
    }

    /* the preview is the exact canvas that goes to the printer, rendered as an image so old
       WebKit (Bluefy) can only scale it - it cannot clip or shift it */
    function drawOffPreview() {
        var box = $('#off-prev');
        if (!box) return;
        var demo = { no: Number(state.settings.next) || 1, name: 'عميل تجربة', phone: '01000000000', fault: 'شاشة مكسورة', cost: '150', ts: Date.now() };
        var src = labelCanvas(demo, state.settings);
        var c = document.createElement('canvas');
        c.width = src.width; c.height = src.height;
        var ctx = c.getContext('2d');
        ctx.fillStyle = '#c9d3da';        /* grey = paper the label no longer covers */
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(src, effX(state.settings), effY(state.settings));
        box.setAttribute('width', String(c.width));
        box.setAttribute('height', String(c.height));
        box.setAttribute('style', 'display:block;width:100%;max-width:100%;height:auto;margin:0;border:0;');
        try { box.src = c.toDataURL('image/png'); } catch (e) { box.alt = 'المعاينة مش متاحة على المتصفح ده'; }
    }

    function syncNudge() {
        var ox = clampOff(state.settings.offX), oy = clampOff(state.settings.offY), fs = clampFont(state.settings.fontScale);
        var xi = $('#off-x'), yi = $('#off-y'), fi = $('#font-scale');
        var xv = $('#off-x-v'), yv = $('#off-y-v'), fv = $('#font-scale-v');
        if (xi) xi.value = ox;
        if (yi) yi.value = oy;
        if (fi) fi.value = fs;
        if (xv) xv.innerHTML = '<bdi dir="ltr">' + ox + '</bdi>';
        if (yv) yv.innerHTML = '<bdi dir="ltr">' + oy + '</bdi>';
        if (fv) fv.innerHTML = '<bdi dir="ltr">' + fs + '</bdi>';
        drawOffPreview();
    }

    function frameSay(text, kind) {
        var el = $('#fstatus');
        if (!el) return;
        el.hidden = false;
        el.className = 'status' + (kind ? ' ' + kind : '');
        el.textContent = text;
    }


    /* ---------- views ---------- */

    var ICONS = {
        plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8.5v7M8.5 12h7"/></svg>',
        list: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><path d="M8 7h11M8 12h11M8 17h11"/><circle cx="4.5" cy="7" r="1.2" fill="currentColor" stroke="none"/><circle cx="4.5" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="4.5" cy="17" r="1.2" fill="currentColor" stroke="none"/></svg>',
        gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="3.2"/><path d="M12 3.6v2.2M12 18.2v2.2M4.6 12H6.8M17.2 12h2.2M6.8 6.8l1.6 1.6M15.6 15.6l1.6 1.6M17.2 6.8l-1.6 1.6M8.4 15.6l-1.6 1.6"/></svg>'
    };

    function shell() {
        var tabs = [['new', 'عميل جديد', ICONS.plus], ['list', 'العملاء', ICONS.list], ['settings', 'الإعدادات', ICONS.gear]];
        var tabHtml = tabs.map(function (t) {
            return '<button role="tab" class="tab' + (state.tab === t[0] ? ' on' : '') + '" data-act="tab" data-tab="' + t[0] + '" aria-selected="' + (state.tab === t[0]) + '">' +
                '<span class="tab-ico">' + t[2] + '</span><span class="tab-lbl">' + t[1] + '</span></button>';
        }).join('');

        return '' +
            '<header class="topbar"><div class="wrap topbar-in">' +
            '<div class="brand"><span class="brand-mark"><svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="7" y="3" width="10" height="18" rx="2.6"/><path d="M10.6 18.4h2.8"/></svg></span><h1 class="shop-name">' + esc(state.settings.shop || 'صيانة المحمول') + '</h1></div>' +
            '<span class="today">' + esc(todayLine()) + '</span>' +
            '</div></header>' +
            '<main class="wrap view" id="view">' + view() + '</main>' +
            '<nav class="tabbar" role="tablist">' + tabHtml + '</nav>';
    }

    function view() {
        if (state.tab === 'list') return viewList();
        if (state.tab === 'settings') return viewSettings();
        return viewNew();
    }

    function viewNew() {
        var editing = state.editing ? findTicket(state.editing) : null;
        var no = editing ? editing.no : (Number(state.settings.next) || 1);
        var dp = dparts(Date.now());

        return '' +
            '<div class="stamp">' +
            '<span class="chip">رقم التذكرة <b><bdi dir="ltr">' + tno(no) + '</bdi></b></span>' +
            '<span class="chip">هيتسجل <b><bdi dir="ltr">' + dp.short + '</bdi> — ' + dp.time + '</b></span>' +
            '</div>' +
            '<form id="form" class="card form-card" autocomplete="off" novalidate>' +
            '<div class="field"><label for="f-name">اسم العميل</label>' +
            '<input id="f-name" name="name" type="text" enterkeyhint="next" value="' + esc(editing ? editing.name : '') + '" placeholder="مثال: أحمد محمود"></div>' +

            '<div class="field"><label for="f-phone">رقم التليفون</label>' +
            '<input id="f-phone" name="phone" type="tel" inputmode="tel" enterkeyhint="next" dir="ltr" style="text-align:right" value="' + esc(editing ? editing.phone : '') + '" placeholder="01xxxxxxxxx"></div>' +

            '<div class="field"><label for="f-fault">العطل</label>' +
            '<textarea id="f-fault" name="fault" enterkeyhint="done" placeholder="مثال: شاشة مكسورة">' + esc(editing ? editing.fault : '') + '</textarea>' +
            '<div class="chips" id="chips">' + CHIPS.map(function (f) {
                return '<button type="button" data-act="chip" data-fault="' + f + '">' + f + '</button>';
            }).join('') + '</div></div>' +

            '<div class="field"><label for="f-cost">التكلفة <span class="opt">(جنيه — اختياري)</span></label>' +
            '<input id="f-cost" name="cost" type="number" inputmode="decimal" min="0" step="5" value="' + esc(editing ? editing.cost : '') + '" placeholder="0"></div>' +

            '<div class="err" id="form-err"></div>' +
            '<button class="btn primary" type="submit" data-act="save">' + (editing ? 'حفظ التعديل' : 'حفظ وطباعة الليبل') + '</button>' +
            (editing ? '<div class="btn-row"><button class="btn ghost" type="button" data-act="cancel-edit">إلغاء التعديل</button></div>' : '') +
            '</form>';
    }

    function viewList() {
        var q = state.query.trim().toLowerCase();
        var list = state.tickets.slice().sort(function (a, b) { return b.ts - a.ts; });
        if (q) {
            list = list.filter(function (t) {
                return (t.name + ' ' + t.phone + ' ' + t.fault + ' ' + tno(t.no)).toLowerCase().indexOf(q) >= 0;
            });
        }
        var items = list.map(card).join('');
        return '' +
            '<div class="search"><input id="search" type="text" placeholder="دوّر بالاسم أو الرقم أو العطل" value="' + esc(state.query) + '">' +
            '<svg class="ico" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"></circle><path d="M20 20l-3.6-3.6"></path></svg></div>' +
            '<p class="count">' + (q ? 'نتايج البحث: ' + list.length : 'محفوظ: ' + state.tickets.length + ' عميل') + '</p>' +
            '<div id="list-items">' + (items || '<div class="empty">' + (state.tickets.length ? 'مفيش نتيجة للبحث ده' : 'لسه مفيش عملاء. سجّل أول عميل من تاب «عميل جديد».') + '</div>') + '</div>';
    }

    function card(t) {
        var dp = dparts(t.ts);
        return '' +
            '<article class="card" data-no="' + t.no + '">' +
            '<div class="card-top"><span class="tno"><bdi dir="ltr">' + tno(t.no) + '</bdi></span><span class="when">' + dp.short + ' · ' + dp.time + '</span></div>' +
            '<p class="cname">' + esc(t.name) + '</p>' +
            '<div class="cphone"><a href="tel:' + esc(t.phone) + '">' + esc(t.phone) + '</a></div>' +
            (t.fault ? '<div class="cfault">' + esc(t.fault) + ' · <span class="cost">' + money(t.cost) + '</span></div>'
                : '<div class="cfault"><span class="cost">' + money(t.cost) + '</span></div>') +
            '<div class="card-actions">' +
            '<button class="p" data-act="label" data-no="' + t.no + '">ليبل</button>' +
            '<button data-act="edit" data-no="' + t.no + '">تعديل</button>' +
            '<button class="d" data-act="del" data-no="' + t.no + '">حذف</button>' +
            '</div></article>';
    }

    function viewSettings() {
        var ox = clampOff(state.settings.offX), oy = clampOff(state.settings.offY), fsc = clampFont(state.settings.fontScale);
        var sizeBtns = Object.keys(SIZES).map(function (k) {
            return '<button data-act="size" data-size="' + k + '" aria-pressed="' + (state.settings.size === k) + '">' + SIZES[k].label + '</button>';
        }).join('');

        var densBtns = [1, 2, 3, 4, 5].map(function (d) {
            return '<button data-act="density" data-density="' + d + '" aria-pressed="' + (Number(state.settings.density) === d) + '">' + d + '</button>';
        }).join('');

        var taskOpts = [['auto', 'تلقائي'], ['B1', 'B1'], ['B21_V1', 'B21_V1'], ['B21_L2B', 'B21_L2B']];
        var taskBtns = taskOpts.map(function (o) {
            return '<button data-act="task" data-task="' + o[0] + '" aria-pressed="' + ((state.settings.task || 'auto') === o[0]) + '">' + o[1] + '</button>';
        }).join('');

        var paperBtns = [['1', 'ملصقات بفاصل'], ['3', 'ورق متصل']].map(function (o) {
            return '<button data-act="labeltype" data-lt="' + o[0] + '" aria-pressed="' + (String(state.settings.labelType || 1) === o[0]) + '">' + o[1] + '</button>';
        }).join('');

        var dirBtns = [['top', 'عادي'], ['left', 'مقلوب ٩٠°']].map(function (o) {
            return '<button data-act="direction" data-dir="' + o[0] + '" aria-pressed="' + ((state.settings.direction || 'top') === o[0]) + '">' + o[1] + '</button>';
        }).join('');

        var btLine = ('bluetooth' in navigator)
            ? '<span style="color:var(--teal)">المتصفح ده بيدعم البلوتوث المباشر</span>'
            : '<span style="color:var(--ink-3)">البلوتوث المباشر مش متاح في المتصفح ده — استخدم Bluefy على الآيفون، أو احفظ صورة الليبل واطبعها من تطبيق NIMBOT</span>';

        return '' +
            '<div class="sect">' +
            '<h3>بيانات المحل</h3>' +
            '<div class="field"><label for="s-shop">اسم المحل <span class="opt">(في البرنامج — مش بيطبع على الليبل)</span></label>' +
            '<input id="s-shop" type="text" value="' + esc(state.settings.shop) + '"></div>' +
            '<div class="field"><label for="s-phone">تليفون المحل <span class="opt">(اختياري)</span></label>' +
            '<input id="s-phone" type="tel" dir="ltr" style="text-align:right" value="' + esc(state.settings.shopPhone) + '"></div>' +
            '<button class="btn primary" data-act="save-settings">حفظ الإعدادات</button>' +
            '</div>' +

            '<div class="sect"><h3>مقاس الليبل</h3>' +
            '<div class="seg">' + sizeBtns + '</div>' +
            '<p>B3S-P بياخد رولات عرض ٢٠–٧٥ مم. ٥٠×٣٠ مم هو الأشهر لليبلات الصغيرة.</p></div>' +

            '<div class="sect"><h3>كثافة الطباعة</h3>' +
            '<div class="seg">' + densBtns + '</div>' +
            '<p>لو الطباعة باهتة زوّد الرقم، ولو بقت غامقة أو بتلزق في الرول قلّله.</p></div>' +

            '<div class="sect"><h3>أمر الطباعة</h3>' +
            '<div class="seg">' + taskBtns + '</div>' +
            '<p>«تلقائي» بيختار الأمر من موديل الطابعة. لو الطابعة بتوصل ومفيش طباعة، جرّب B21_V1.</p></div>' +

            '<div class="sect"><h3>نوع الورق</h3>' +
            '<div class="seg">' + paperBtns + '</div>' +
            '<p>«ملصقات بفاصل» لو الرول ليبلات، و«ورق متصل» لو الرول شريط متواصل.</p></div>' +

            '<div class="sect"><h3>اتجاه الطباعة</h3>' +
            '<div class="seg">' + dirBtns + '</div>' +
            '<p>لو الليبل طلع مقلوب أو مقصوص، غيّر الاتجاه وجرّب تاني.</p></div>' +

            '<div class="sect"><h3>ضبط موضع الطباعة</h3>' +
            '<p>الأرقام دي بتتحسب من نقطة الصفر المضبوطة للمحل — ٠ / ٠ / ١٠٠ معناها إن الطباعة زي ما هي مظبوطة دلوقتي. ٨ نقط = ١ مم. الرمادي = ورق فاضي بعد ما المحتوى اتحرك. «حجم الخط» ١٠٠٪ = مقاس الخط المضبوط.</p>' +
            '<div class="pv-wrap"><img id="off-prev" alt="معاينة الليبل" /></div>' +
            '<p class="ver" id="app-ver">نسخة الصفحة <bdi dir="ltr">' + APP_VER + '</bdi></p>' +
            '<div class="field"><label for="off-x">أفقي <span class="opt">(سالب = لليسار)</span> <b class="nval" id="off-x-v"><bdi dir="ltr">' + ox + '</bdi></b></label>' +
            '<div class="nudge"><button class="nbtn" data-act="nudge" data-ax="offX" data-d="-1" aria-label="نقطة لليسار">\u2212</button>' +
            '<input id="off-x" type="range" min="' + (-OFF_MAX) + '" max="' + OFF_MAX + '" step="1" value="' + ox + '" data-ax="offX">' +
            '<button class="nbtn" data-act="nudge" data-ax="offX" data-d="1" aria-label="نقطة لليمين">+</button>' +
            '</div></div>' +
            '<div class="field"><label for="off-y">عمودي <span class="opt">(سالب = لفوق)</span> <b class="nval" id="off-y-v"><bdi dir="ltr">' + oy + '</bdi></b></label>' +
            '<div class="nudge"><button class="nbtn" data-act="nudge" data-ax="offY" data-d="-1" aria-label="نقطة لفوق">\u2212</button>' +
            '<input id="off-y" type="range" min="' + (-OFF_MAX) + '" max="' + OFF_MAX + '" step="1" value="' + oy + '" data-ax="offY">' +
            '<button class="nbtn" data-act="nudge" data-ax="offY" data-d="1" aria-label="نقطة لتحت">+</button>' +
            '</div></div>' +
            '<div class="field"><label for="font-scale">حجم الخط <span class="opt">(٪)</span> <b class="nval" id="font-scale-v"><bdi dir="ltr">' + fsc + '</bdi></b></label>' +
            '<div class="nudge"><button class="nbtn" data-act="nudge" data-ax="fontScale" data-d="-2" aria-label="أصغر">\u2212</button>' +
            '<input id="font-scale" type="range" min="' + FONT_MIN + '" max="' + FONT_MAX + '" step="1" value="' + fsc + '" data-ax="fontScale">' +
            '<button class="nbtn" data-act="nudge" data-ax="fontScale" data-d="2" aria-label="أكبر">+</button>' +
            '</div></div>' +
            '<div class="btn-row"><button class="btn small" data-act="nudge" data-ax="reset">تصفير المؤشرات (نقطة الصفر)</button></div>' +
            '<button class="btn primary" data-act="test-frame">اطبع إطار اختبار</button>' +
            '<div class="status" id="fstatus" hidden></div>' +
            '<pre class="plog" id="fplog" dir="ltr" hidden></pre>' +
            '<p class="hint">إطار الاختبار بيرسم مستطيل على بعد ١ مم من حدود الليبل، والأرقام اللي جواه هي الإزاحة المستخدمة. لو المسافة على اليمين مش زي الشمال، حرّك الأفقي؛ ولو فوق مش زي تحت، حرّك العمودي. الإزاحة بتتطبق على الطباعة وعلى الصورة المحفوظة، مش على التصميم نفسه.</p>' +
            '</div>' +

            '<div class="sect"><h3>الطابعة</h3>' +
            '<p>' + btLine + '</p>' +
            '<button class="btn" data-act="test-print">اطبع ليبل تجربة</button></div>' +

            '<div class="sect"><h3>زرار على الشاشة الرئيسية</h3>' +
            '<p>عشان يبقى للبرنامج أيقونة على الشاشة الرئيسية تفتحه جوه Bluefy على طول، اعمل اختصار مرة واحدة:</p>' +
            '<ol class="steps">' +
            '<li>افتح تطبيق «الاختصارات» (Shortcuts) على الآيفون.</li>' +
            '<li>اضغط «+» لعمل اختصار جديد.</li>' +
            '<li>اضغط «إضافة إجراء»، وابحث عن «فتح عناوين URL» (Open URLs) وضيفه.</li>' +
            '<li>في خانة العنوان اكتب السطر ده بالظبط (انسخه زي ما هو):<div class="urlline" dir="ltr">bluefy://open?url=https://becooro89-glitch.github.io/repair/</div></li>' +
            '<li>اضغط على اسم الاختصار فوق، سمّيه «صيانة المحمول»، واختار صورة من الصور (نزّل الأيقونة من تحت الأول).</li>' +
            '<li>اضغط «تم»، وبعدين من زرار «⋯» اختار «إضافة إلى الشاشة الرئيسية».</li>' +
            '</ol>' +
            '<p class="hint">مهم: ما تستخدمش «إضافة إلى الشاشة الرئيسية» من سفاري — بتفتح في سفاري والبلوتوث مش هيشتغل.</p>' +
            '<a class="btn small" href="icon-512.png" download="repair-icon.png">تنزيل أيقونة البرنامج</a>' +
            '</div>' +

            '<div class="sect"><h3>البيانات</h3>' +
            '<p>' + (state.storage ? 'البيانات محفوظة على الجهاز ده بس.' : 'متصفحك مانع الحفظ — البيانات هتضيع لو قفلت الصفحة. افتحها في Bluefy أو Safari عادي.') + '</p>' +
            '<button class="btn" data-act="csv">تنزيل كل العملاء (CSV)</button>' +
            '<div class="btn-row"><button class="btn small" data-act="backup">نسخة احتياطية</button>' +
            '<button class="btn small" data-act="restore">استرجاع</button></div>' +
            '<input type="file" id="restore-file" accept="application/json,.json" style="display:none">' +
            '<div class="btn-row"><button class="btn ghost" data-act="wipe" style="color:var(--red)">مسح كل البيانات</button></div>' +
            '</div>' +

            '<p class="foot">الطباعة المباشرة بتستخدم مكتبة niimbluelib مفتوحة المصدر (MIT).<br>مفيش أي بيانات بتطلع من الجهاز.</p>';
    }

    /* ---------- label sheet ---------- */

    function openLabel(t) {
        sheetTicket = t;
        var size = SIZES[state.settings.size] || SIZES['50x30'];
        var root = $('#sheet-root');
        try {
            root.innerHTML = '' +
                '<div class="sheet sheet-lite" data-act="sheet-bg">' +
                '<div class="sheet-card sheet-lite-card" role="dialog">' +
                '<div class="sheet-head"><h2>ليبل <bdi dir="ltr">' + tno(t.no) + '</bdi> — ' + esc(t.name) + '</h2>' +
                '<button data-act="close-sheet">تم</button></div>' +
                '<div class="label-wrap" id="label-wrap"></div>' +
                '<p class="hint"><bdi dir="ltr">' + size.label.replace(' مم', '') + '</bdi> مم · <bdi dir="ltr">' + (size.w * 8) + ' × ' + (size.h * 8) + '</bdi> بكسل</p>' +
                '<div class="status" id="pstatus" hidden></div>' +
                '<pre class="plog" id="plog" dir="ltr" hidden></pre>' +
                '<button class="btn teal" data-act="print" data-no="' + t.no + '">اطبع على الطابعة B3S-P</button>' +
                '<div class="btn-row"><button class="btn" data-act="share" data-no="' + t.no + '">حفظ / مشاركة الصورة</button></div>' +
                '<div class="btn-row"><button class="btn ghost small" data-act="diag">تشخيص الاتصال بالطابعة</button></div>' +
                '<div class="btn-row"><button class="btn ghost small" data-act="copy-log">نسخ سطور التشخيص</button></div>' +
                '<div class="more-lite">' +
                '<h3 class="steps-title">طباعة الليبل من تطبيق NIIMBOT (من غير بلوتوث من المتصفح)</h3>' +
                '<ol class="steps">' +
                '<li>اضغط «حفظ / مشاركة الصورة». لو ظهرت قائمة المشاركة اختار «حفظ الصورة». لو ما ظهرتش، الصورة هتفتح لوحدها — اضغط عليها مطولاً واختار «حفظ في الصور».</li>' +
                '<li>افتح تطبيق NIIMBOT وشغّل الطابعة B3S-P.</li>' +
                '<li>لو الطابعة مش موصولة في التطبيق: «أنا» ← «جهازي» ← «إضافة جهاز» واختار B3S-P.</li>' +
                '<li>من أول التطبيق اضغط «+» أو «تسمية جديدة»، واختار مقاس الرول ' + size.label + '.</li>' +
                '<li>من أدوات التصميم اختار «صورة» (Image)، واختار الصورة اللي حفظتها من الاستوديو.</li>' +
                '<li>اسحب أركان الصورة لحد ما تملا الليبل بالكامل.</li>' +
                '<li>اضغط «طباعة».</li>' +
                '</ol>' +
                '<p class="hint">لو رجعت تجرب البلوتوث من المتصفح: اقفل تطبيق NIIMBOT الأول — الطابعة بتتكلم مع جهاز/تطبيق واحد بس في نفس الوقت.</p>' +
                '</div>' +
                '</div></div>';

            /* render the exact print canvas into an <img>: old WebKit (Bluefy) can only scale an
               image, so the preview cannot drift, overhang or clip like a live canvas can */
            var wrap = root.querySelector('#label-wrap');
            var canvas = labelForPrint(t, state.settings);
            var img = document.createElement('img');
            img.className = 'label-img';
            img.alt = 'ليبل ' + tno(t.no);
            img.setAttribute('width', String(canvas.width));
            img.setAttribute('height', String(canvas.height));
            img.setAttribute('style', 'display:block;width:100%;max-width:100%;height:auto;margin:0 auto;');
            img.src = canvas.toDataURL('image/png');
            wrap.appendChild(img);
        } catch (e) {
            root.innerHTML = '<div class="sheet sheet-lite"><div class="sheet-card sheet-lite-card">' +
                '<div class="sheet-head"><h2>الليبل</h2><button data-act="close-sheet">تم</button></div>' +
                '<p class="hint">حصل خطأ في رسم الليبل: ' + esc(String(e && e.message ? e.message : e)) + '</p></div></div>';
        }
    }

    function closeSheet() {
        $('#sheet-root').innerHTML = '';
    }

    function setStatus(text, kind) {
        if (say) { say(text, kind); return; }
        var el = $('#pstatus');
        if (!el) return;
        el.hidden = false;
        el.className = 'status' + (kind ? ' ' + kind : '');
        el.textContent = text;
    }

    /* ---------- printing ---------- */

    function btReady() {
        return ('bluetooth' in navigator) && typeof niimbluelib !== 'undefined';
    }

    function connectPrinter() {
        return new Promise(function (resolve, reject) {
            if (!btReady()) { reject(new Error('nobt')); return; }
            if (ble.client && ble.connected) { resolve(ble.client); return; }

            var client = new niimbluelib.NiimbotBluetoothClient();
            client.on('connect', function () { ble.connected = true; });
            client.on('disconnect', function () { ble.connected = false; ble.client = null; });
            client.on('printprogress', function (e) {
                var pct = Math.round(e.pagePrintProgress || 0);
                setStatus('جاري الطباعة… ' + pct + '%');
            });

            function libraryConnect() {
                plog('picker: عبر المكتبة (فلتر أسماء Niimbot)');
                return client.connect().then(function () { ble.client = client; resolve(client); });
            }

            /* own picker first: acceptAllDevices avoids the library's name filter,
               which on iOS can leave the picker empty. Any failure falls back. */
            var pick = null;
            try {
                if (navigator.bluetooth && navigator.bluetooth.requestDevice) {
                    plog('picker: فتح نافذة اختيار الطابعة…');
                    pick = navigator.bluetooth.requestDevice({
                        acceptAllDevices: true,
                        optionalServices: ['e7810a71-73ae-499d-8c15-faa9aef0c3f2']
                    });
                }
            } catch (e) {
                plog('picker ERR: ' + errText(e));
            }

            if (!pick) { libraryConnect().catch(reject); return; }

            pick.then(function (device) {
                plog('picked: ' + (device.name || '(بلا اسم)') + ' id=' + String(device.id || '').slice(0, 12));
                return client.connect({ authorizedDevice: device });
            }).then(function () {
                ble.client = client;
                resolve(client);
            }).catch(function (e) {
                plog('own-picker ERR: ' + errText(e));
                if (/cancel|chooser|No device|NotFoundError|AbortError/i.test(errText(e))) { reject(e); return; }
                libraryConnect().catch(reject);
            });
        });
    }

    function afterPaint(fn) {
        if (typeof requestAnimationFrame !== 'function') { setTimeout(fn, 60); return; }
        requestAnimationFrame(function () { requestAnimationFrame(function () { setTimeout(fn, 40); }); });
    }

    function plog(line) {
        var el = $('#plog') || $('#fplog');
        if (!el) return;
        el.hidden = false;
        el.textContent += (el.textContent ? '\n' : '') + line;
        el.scrollTop = el.scrollHeight;
    }

    function errText(e) {
        if (!e) return 'unknown';
        return (e.name ? e.name + ': ' : '') + (e.message ? e.message : String(e));
    }

    function describeInfo(client) {
        var info = null;
        try { info = client.getPrinterInfo ? client.getPrinterInfo() : null; } catch (e) { info = null; }
        if (!info) return 'info: n/a';
        var bits = [];
        if (info.modelId != null) bits.push('model=' + info.modelId);
        if (info.serial) bits.push('serial=' + info.serial);
        if (info.protocolVersion != null) bits.push('proto=' + info.protocolVersion);
        if (info.connectResult != null) bits.push('connect=' + info.connectResult);
        if (info.batteryPercents != null) bits.push('batt=' + info.batteryPercents);
        return 'info: ' + (bits.length ? bits.join(' ') : JSON.stringify(info));
    }

    function pickTask(client) {
        var want = state.settings.task || 'auto';
        if (want !== 'auto') return want;
        try { if (client.getPrintTaskType) { var t = client.getPrintTaskType(); if (t) return t; } } catch (e) { }
        try { if (client.protocol && client.protocol.getPrintTaskType) { var t2 = client.protocol.getPrintTaskType(); if (t2) return t2; } } catch (e) { }
        return 'B1';
    }

    function diagnose() {
        plog('--- تشخيص ---');
        plog('ua: ' + navigator.userAgent);
        plog('bluefy: ' + (/Bluefy/i.test(navigator.userAgent) ? 'yes' : 'no') + ' | bluetooth: ' + ('bluetooth' in navigator) + ' | lib: ' + (typeof niimbluelib));
        if (!btReady()) { setStatus('المتصفح ده مش بيدعم البلوتوث المباشر. على الآيفون افتح الصفحة في Bluefy.', 'bad'); return; }
        setStatus('بندوّر على الطابعة…');
        connectPrinter().then(function (client) {
            plog('connect: ok');
            setStatus('متوصّل ✓ — بقرا بيانات الطابعة…', 'ok');
            return (client.fetchPrinterInfo ? client.fetchPrinterInfo() : Promise.resolve()).then(function () {
                plog(describeInfo(client));
                plog('task: ' + pickTask(client) + ' | labelType ' + (state.settings.labelType || 1) + ' | density ' + state.settings.density + ' | dir ' + (state.settings.direction || 'top'));
                setStatus('قراية البيانات خلصت — شوف السطور تحت.', 'ok');
            });
        }).catch(function (e) {
            plog('connect ERR: ' + errText(e));
            setStatus('مش قادر أوصل بالطابعة.', 'bad');
        });
    }

    function printTicket(t) {
        say = null;
        sendToPrinter(function () { return labelForPrint(t, state.settings); },
            document.querySelector('[data-act="print"]'), 'طباعة ' + tno(t.no));
    }

    function printFrame() {
        var fst = $('#fstatus');
        if (fst) { fst.hidden = true; fst.textContent = ''; }
        var fl = $('#fplog');
        if (fl) { fl.hidden = true; fl.textContent = ''; }
        say = frameSay;
        sendToPrinter(frameForPrint,
            document.querySelector('[data-act="test-frame"]'), 'إطار اختبار');
    }

    function sendToPrinter(makeCanvas, btn, tag) {
        if (btn) btn.disabled = true;
        plog('--- ' + tag + ' ---');

        if (!btReady()) {
            plog('bluetooth: ' + ('bluetooth' in navigator) + ' | lib: ' + (typeof niimbluelib));
            setStatus('المتصفح ده مش بيدعم البلوتوث المباشر. على الآيفون افتح الصفحة في تطبيق Bluefy.', 'bad');
            if (btn) btn.disabled = false;
            return;
        }

        setStatus('بندوّر على الطابعة…');
        plog('bluetooth: yes');
        setTimeout(function () {
            if (!ble.connected) plog('watchdog: لسه مستني — لو نافذة الاختيار مش ظاهرة يبقى Bluefy واقف عند طلب البلوتوث');
        }, 12000);

        connectPrinter().then(function (client) {
            plog('connect: ok');
            setStatus('متوصّل بالطابعة، جاري تجهيز الليبل…');
            var infoP;
            try {
                infoP = (client.fetchPrinterInfo ? client.fetchPrinterInfo() : Promise.resolve())
                    .catch(function (e) { plog('info ERR: ' + errText(e)); });
            } catch (e) { plog('info ERR: ' + errText(e)); infoP = Promise.resolve(); }
            return infoP.then(function () {
                plog(describeInfo(client));
                var taskName = pickTask(client);
                var canvas = makeCanvas();
                var dir = state.settings.direction || 'top';
                var encoded = niimbluelib.ImageEncoder.encodeCanvas(canvas, niimbluelib.PageColorType.SingleColor, dir);
                var opts = {
                    totalPages: 1,
                    statusPollIntervalMs: 150,
                    statusTimeoutMs: 8000,
                    pageTimeoutMs: 20000,
                    pageColor: niimbluelib.PageColorType.SingleColor,
                    density: Number(state.settings.density) || 3,
                    labelType: Number(state.settings.labelType) || 1
                };
                plog('task: ' + taskName + ' | ' + canvas.width + 'x' + canvas.height + ' | labelType ' + opts.labelType + ' | density ' + opts.density + ' | dir ' + dir);

                var task;
                try {
                    task = client.protocol.newPrintTask(taskName, opts);
                } catch (e) {
                    plog('task ERR: ' + errText(e));
                    setStatus('أمر الطباعة «' + taskName + '» مش متاح على الطابعة دي. غيّره من الإعدادات ← أمر الطباعة وجرّب تاني.', 'bad');
                    if (btn) btn.disabled = false;
                    return;
                }

                setStatus('بتبعت الليبل للطابعة…');
                return task.printInit()
                    .then(function () { plog('init: ok'); return task.printPage(encoded, 1); })
                    .then(function () { plog('page: sent'); return task.waitForPageFinished(); })
                    .then(function () { plog('page: done'); return task.waitForFinished(); })
                    .then(function () {
                        plog('print: done');
                        setStatus('تمت الطباعة ✓', 'ok');
                    })
                    .catch(function (e) {
                        plog('print ERR: ' + errText(e));
                        setStatus(printError(e), 'bad');
                    })
                    .then(function () {
                        return task.printEnd().catch(function (e) { plog('end ERR: ' + errText(e)); });
                    })
                    .then(function () { if (btn) btn.disabled = false; });
            });
        }).catch(function (e) {
            if (btn) btn.disabled = false;
            var m = errText(e);
            plog('connect ERR: ' + m);
            if (/cancel|chooser|No device|NotFoundError/i.test(m)) {
                setStatus('مفيش طابعة اتاختارت. شغّل B3S-P وقرّبها من الموبايل وجرب تاني.', 'bad');
            } else if (/SecurityError|user gesture|requestDevice/i.test(m)) {
                setStatus('المتصفح محتاج ضغطة من إيدك عشان يفتح اختيار الطابعة — دوس على الزرار تاني بنفسك.', 'bad');
            } else if (/GATT|network/i.test(m)) {
                setStatus('الطابعة مش بترد. اتأكد إنها شغالة ومش متوصلة بتطبيق NIMBOT، وجرب تاني.', 'bad');
            } else {
                setStatus('حصل خطأ: ' + m, 'bad');
            }
        });
    }

    function printError(e) {
        var m = String(e && e.message ? e.message : e);
        if (/timeout/i.test(m)) return 'الطابعة مبعتتش رد. اتأكد إن الرول متحمّل صح وجرب تاني.';
        return 'الطباعة وقفت: ' + m;
    }

    function canvasToFile(canvas, name) {
        try {
            var url = canvas.toDataURL('image/png');
            var bin = atob(url.split(',')[1]);
            var arr = new Uint8Array(bin.length);
            for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
            return new File([arr], name, { type: 'image/png' });
        } catch (e) { return null; }
    }

    /* lazy: the PNG is only produced when he taps save */
    function saveLabel(t) {
        var canvas = labelForPrint(t, state.settings);
        var name = 'label-' + pad3(t.no) + '.png';
        var file = canvasToFile(canvas, name);

        var canShareFiles = false;
        try { canShareFiles = !!(file && navigator.share && navigator.canShare && navigator.canShare({ files: [file] })); } catch (e) { canShareFiles = false; }

        if (canShareFiles) {
            navigator.share({ files: [file], title: 'ليبل ' + tno(t.no) })
                .then(function () { setStatus('لو اخترت «حفظ الصورة» بقت في الصور ✓', 'ok'); })
                .catch(function () { openImage(t); });
            return;
        }
        openImage(t);
    }

    function openImage(t) {
        var size = SIZES[state.settings.size] || SIZES['50x30'];
        var canvas = labelForPrint(t, state.settings);
        var name = 'label-' + pad3(t.no) + '.png';
        var url;
        try { url = canvas.toDataURL('image/png'); } catch (e) { setStatus('مش قادر أجهّز الصورة: ' + errText(e), 'bad'); return; }

        var root = $('#sheet-root');
        var old = root.innerHTML;
        var box = document.createElement('div');
        box.className = 'sheet sheet-lite imgview';
        box.innerHTML =
            '<div class="sheet-card sheet-lite-card">' +
            '<div class="sheet-head"><h2>صورة الليبل</h2><button data-act="close-image">رجوع</button></div>' +
            '<p class="hint">اضغط مطولاً على الصورة ← «حفظ في الصور».</p>' +
            '<img class="label-img" alt="ليبل ' + tno(t.no) + '" src="' + url + '">' +
            '<p class="hint">مقاس الصورة <bdi dir="ltr">' + canvas.width + ' × ' + canvas.height + '</bdi> بكسل = ' + size.label + ' عند ٢٠٣ نقطة/بوصة.</p>' +
            '<a class="btn" download="' + name + '" href="' + url + '">تنزيل الصورة (لو الحفظ المطول مش شغال)</a>' +
            '</div>';
        root.appendChild(box);

        box.querySelector('[data-act="close-image"]').addEventListener('click', function () {
            root.removeChild(box);
        });
    }

    function download(name, text, type) {
        var blob = new Blob(['\ufeff' + text], { type: type || 'text/csv;charset=utf-8' });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    }

    function csvText() {
        var rows = state.tickets.slice().sort(function (a, b) { return a.no - b.no; });
        var head = ['رقم', 'الاسم', 'الموبايل', 'العطل', 'التكلفة', 'التاريخ', 'الوقت'];
        var q = function (v) {
            var s = String(v == null ? '' : v);
            return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
        };
        var lines = rows.map(function (t) {
            var dp = dparts(t.ts);
            return [tno(t.no), t.name, t.phone, t.fault, t.cost, dp.date, dp.time].map(q).join(',');
        });
        return [head.join(',')].concat(lines).join('\n');
    }

    /* ---------- events ---------- */

    function saveForm(e) {
        if (e) e.preventDefault();
        var name = $('#f-name').value.trim();
        var phone = $('#f-phone').value.trim();
        var fault = $('#f-fault').value.trim();
        var cost = $('#f-cost').value.trim();
        var err = $('#form-err');

        if (!name) { err.textContent = 'اكتب اسم العميل الأول.'; $('#f-name').focus(); return; }
        if (!phone) { err.textContent = 'اكتب رقم التليفون.'; $('#f-phone').focus(); return; }
        err.textContent = '';

        if (state.editing) {
            var t = findTicket(state.editing);
            if (t) { t.name = name; t.phone = phone; t.fault = fault; t.cost = cost; }
            state.editing = null;
            state.tab = 'list';
            persistTickets();
            render();
            window.scrollTo(0, 0);
            return;
        }

        var rec = { no: nextNumber(), name: name, phone: phone, fault: fault, cost: cost, ts: Date.now() };
        state.tickets.push(rec);
        persistTickets();
        render();
        openLabel(rec);
    }

    function onClick(e) {
        var el = e.target.closest('[data-act]');
        if (!el) return;
        var act = el.getAttribute('data-act');
        var no = el.getAttribute('data-no');

        if (act === 'tab') {
            state.tab = el.getAttribute('data-tab');
            state.editing = null;
            render();
            window.scrollTo(0, 0);
            return;
        }

        if (act === 'chip') {
            var ta = $('#f-fault');
            var val = el.getAttribute('data-fault');
            ta.value = ta.value.trim() ? ta.value.trim() + ' + ' + val : val;
            ta.focus();
            return;
        }

        if (act === 'save') { saveForm(e); return; }

        if (act === 'cancel-edit') { state.editing = null; render(); return; }

        if (act === 'label') { var t = findTicket(no); if (t) openLabel(t); return; }

        if (act === 'edit') {
            state.editing = Number(no);
            state.tab = 'new';
            render();
            window.scrollTo(0, 0);
            return;
        }

        if (act === 'del') {
            if (!el.classList.contains('confirm')) {
                el.classList.add('confirm');
                el.textContent = 'متأكد؟';
                setTimeout(function () {
                    el.classList.remove('confirm');
                    el.textContent = 'حذف';
                }, 4000);
                return;
            }
            state.tickets = state.tickets.filter(function (x) { return x.no !== Number(no); });
            persistTickets();
            render();
            return;
        }

        if (act === 'close-sheet' || act === 'sheet-bg') { closeSheet(); return; }

        if (act === 'print') {
            var pt = sheetTicket || findTicket(no);
            if (pt) {
                plog('tap ' + new Date().toLocaleTimeString() + ' | build 3');
                setStatus('بنجهّز الطابعة…');
                afterPaint(function () { printTicket(pt); });
            }
            return;
        }

        if (act === 'share') { var st = sheetTicket || findTicket(no); if (st) saveLabel(st); return; }

        if (act === 'nudge') {
            var ax = el.getAttribute('data-ax');
            if (ax === 'reset') { state.settings.offX = 0; state.settings.offY = 0; state.settings.fontScale = 100; }
            else if (ax === 'fontScale') { state.settings.fontScale = clampFont((Number(state.settings.fontScale) || 100) + Number(el.getAttribute('data-d') || 0)); }
            else { state.settings[ax] = clampOff((Number(state.settings[ax]) || 0) + Number(el.getAttribute('data-d') || 0)); }
            persistSettings();
            syncNudge();
            return;
        }

        if (act === 'test-frame') { printFrame(); return; }

        if (act === 'size') {
            state.settings.size = el.getAttribute('data-size');
            persistSettings();
            render();
            return;
        }

        if (act === 'density') {
            state.settings.density = Number(el.getAttribute('data-density'));
            persistSettings();
            render();
            return;
        }

        if (act === 'task') { state.settings.task = el.getAttribute('data-task'); persistSettings(); render(); return; }

        if (act === 'labeltype') { state.settings.labelType = Number(el.getAttribute('data-lt')); persistSettings(); render(); return; }

        if (act === 'direction') { state.settings.direction = el.getAttribute('data-dir'); persistSettings(); render(); return; }

        if (act === 'diag') { diagnose(); return; }

        if (act === 'copy-log') {
            var lg = $('#plog');
            var txt = lg ? lg.textContent : '';
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(txt).then(function () { setStatus('اتنسخ ✓ — الصقه في واتساب.', 'ok'); })
                    .catch(function () { setStatus('مش قادر أنسخ تلقائيًا — اضغط مطولاً على السطور واختار نسخ.', 'bad'); });
            } else {
                setStatus('اضغط مطولاً على السطور واختار نسخ.', 'bad');
            }
            return;
        }

        if (act === 'save-settings') {
            state.settings.shop = $('#s-shop').value.trim() || 'صيانة المحمول';
            state.settings.shopPhone = $('#s-phone').value.trim();
            persistSettings();
            render();
            return;
        }

        if (act === 'test-print') {
            var demo = { no: Number(state.settings.next) || 1, name: 'عميل تجربة', phone: '01000000000', fault: 'تجربة طباعة', cost: '0', ts: Date.now() };
            openLabel(demo);
            return;
        }

        if (act === 'csv') {
            download('customers-' + new Date().toISOString().slice(0, 10) + '.csv', csvText());
            return;
        }

        if (act === 'backup') {
            download('repair-backup-' + new Date().toISOString().slice(0, 10) + '.json', JSON.stringify({ tickets: state.tickets, settings: state.settings }), 'application/json');
            return;
        }

        if (act === 'restore') { $('#restore-file').click(); return; }

        if (act === 'wipe') {
            if (!el.classList.contains('confirm')) {
                el.classList.add('confirm');
                el.textContent = 'اضغط تاني للمسح النهائي';
                setTimeout(function () { el.classList.remove('confirm'); el.textContent = 'مسح كل البيانات'; }, 4000);
                return;
            }
            state.tickets = [];
            state.settings.next = 1;
            persistTickets();
            persistSettings();
            render();
            return;
        }
    }

    function onInput(e) {
        var nax = e.target.getAttribute ? e.target.getAttribute('data-ax') : null;
        if (nax) {
            state.settings[nax] = (nax === 'fontScale') ? clampFont(e.target.value) : clampOff(e.target.value);
            persistSettings();
            syncNudge();
            return;
        }
        if (e.target.id === 'search') {
            state.query = e.target.value;
            var list = state.tickets.slice().sort(function (a, b) { return b.ts - a.ts; });
            var q = state.query.trim().toLowerCase();
            if (q) list = list.filter(function (t) {
                return (t.name + ' ' + t.phone + ' ' + t.fault + ' ' + tno(t.no)).toLowerCase().indexOf(q) >= 0;
            });
            var box = $('#list-items');
            if (box) box.innerHTML = list.map(card).join('') || '<div class="empty">مفيش نتيجة للبحث ده</div>';
            var c = document.querySelector('.count');
            if (c) c.textContent = q ? 'نتايج البحث: ' + list.length : 'محفوظ: ' + state.tickets.length + ' عميل';
        }
    }

    function onRestore(e) {
        var file = e.target.files && e.target.files[0];
        if (!file) return;
        var reader = new FileReader();
        reader.onload = function () {
            try {
                var data = JSON.parse(String(reader.result));
                var incoming = Array.isArray(data) ? data : (data.tickets || []);
                var byNo = {};
                state.tickets.forEach(function (t) { byNo[t.no] = t; });
                incoming.forEach(function (t) { if (t && t.no) byNo[t.no] = t; });
                state.tickets = Object.keys(byNo).map(function (k) { return byNo[k]; });
                if (data.settings) assign(state.settings, data.settings);
                persistTickets();
                persistSettings();
                render();
                alert('تم استرجاع ' + incoming.length + ' عميل.');
            } catch (err) {
                alert('الملف مش مقروء.');
            }
        };
        reader.readAsText(file);
    }

    function render() {
        document.getElementById('app').innerHTML = shell();
        var form = $('#form');
        if (form) form.addEventListener('submit', saveForm);
        var restore = $('#restore-file');
        if (restore) restore.addEventListener('change', onRestore);
        if ($('#off-prev')) drawOffPreview();
    }

    function boot() {
        load();
        render();
        var isBluefy = /Bluefy/i.test(navigator.userAgent);
        if ('serviceWorker' in navigator && location.protocol === 'https:' && !isBluefy) {
            navigator.serviceWorker.register('./sw.js').catch(function () { });
        }
        if (isBluefy && navigator.serviceWorker && navigator.serviceWorker.getRegistrations) {
            navigator.serviceWorker.getRegistrations().then(function (rs) {
                rs.forEach(function (r) { r.unregister(); });
            }).catch(function () { });
        }
        var app = document.getElementById('app');
        /* the label sheet lives in #sheet-root, outside #app - delegate from the document
           so the sheet's buttons (print / save / diagnostics / close) actually work */
        document.addEventListener('click', onClick);
        app.addEventListener('input', onInput);

        window.addEventListener('beforeunload', function () { persistTickets(); });
    }

    window.__repair = { labelCanvas: labelCanvas, labelForPrint: labelForPrint, frameCanvas: frameCanvas, shifted: shifted, state: state };

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
})();
