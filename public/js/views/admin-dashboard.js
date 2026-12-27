import { api } from '../api.js';
import { html, el, $, $$, modal, toast } from '../ui.js';
import { refresh } from '../router.js';
const number = n => new Intl.NumberFormat('ms-MY').format(Number(n)||0);
const date = n => n ? new Intl.DateTimeFormat('ms-MY',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Kuala_Lumpur'}).format(new Date(n)) : '—';
const status = u => u.suspended ? 'Digantung' : u.deactivated ? 'Dinyahaktif' : u.privateAccount ? 'Privat' : 'Aktif';
export function renderOverview(body,s) {
 body.replaceChildren(el(html`<section class="admin-overview">
  <div class="admin-metrics">${[
   ['Jumlah pengguna',s.totalUsers,`${number(s.newUsersToday)} pendaftaran hari ini`],
   ['Jumlah video',s.totalVideos,`${number(s.newVideosToday)} video hari ini`],
   ['Pengguna baharu · 7 hari',s.newUsersWeek,'7 × 24 jam terakhir'],
   ['Video baharu · 7 hari',s.newVideosWeek,'7 × 24 jam terakhir'],
  ].map(([label,n,note])=>html`<article class="admin-metric"><span>${label}</span><strong>${number(n)}</strong><small>${note}</small></article>`)}</div>
  <div class="admin-panels"><article class="admin-panel"><h2>Perlu perhatian</h2>
    <a href="/admin?tab=open"><span>Laporan belum selesai</span><strong>${number(s.openReports)} →</strong></a>
    <a href="/admin?tab=suspended"><span>Akaun digantung</span><strong>${number(s.suspendedUsers)} →</strong></a>
    <a href="/admin?tab=videos"><span>Video disembunyikan</span><strong>${number(s.hiddenVideos)} →</strong></a>
    <div><span>Komen disembunyikan</span><strong>${number(s.hiddenComments)}</strong></div>
  </article><article class="admin-panel"><h2>Tindakan pantas</h2>
    <a href="/admin?tab=videos">Semak video terkini <span>→</span></a>
    <a href="/admin?tab=directory">Semak pengguna <span>→</span></a>
    <a href="/admin?tab=log">Lihat rekod moderasi <span>→</span></a>
    <div><span>Rekod komen tersimpan</span><strong>${number(s.totalComments)}</strong></div>
  </article></div>
  <p class="muted small">Dikemas kini: ${date(s.updatedAt)} · Waktu Malaysia. Jumlah pengguna ialah profil Tiotik berdaftar, termasuk akaun digantung/dinyahaktif. Kiraan video termasuk video privat/disembunyikan. Muat semula untuk data terkini.</p>
  <p class="muted small">Status dalam talian dan sejarah log masuk belum direkodkan. Kandungan DM peribadi tidak dipaparkan.</p>
 </section>`));
}
function searchable(body,title,note,table,items) {
 const root=el(html`<section><div class="admin-list-heading"><div><h2>${title}</h2><p class="small muted">${note}</p></div><label class="field"><span>Cari dalam senarai ini</span><input type="search" class="admin-search" placeholder="Nama atau teks…"></label></div><p class="admin-search-count small" aria-live="polite"></p><div class="table-wrap">${table}</div></section>`);
 const rows=$$('tbody tr',root),count=$('.admin-search-count',root);
 const apply=()=>{const q=$('.admin-search',root).value.toLowerCase().trim();let n=0;rows.forEach(row=>{row.hidden=!row.textContent.toLowerCase().includes(q);if(!row.hidden)n++;});count.textContent=`${n} daripada ${items.length} rekod dipaparkan`;};
 $('.admin-search',root).addEventListener('input',apply);apply();body.replaceChildren(root);return root;
}
export async function renderDirectory(body) {
 const {items}=await api.get('/api/admin/directory');
 const root=searchable(body,'Pengguna terkini','Sehingga 100 profil terbaharu; carian hanya dalam senarai yang dimuatkan.',html`<table class="posts"><thead><tr><th>Pengguna</th><th>Daftar (MY)</th><th>Status</th><th>Pengikut</th><th>Peranan</th><th>Tindakan</th></tr></thead><tbody>${items.map(u=>html`<tr><td><a href="/@${u.username}"><strong>@${u.username}</strong></a><br><small>${u.displayName}</small></td><td>${date(u.createdAt)}</td><td><span class="chip">${status(u)}</span></td><td>${number(u.followers)}</td><td>${u.role==='admin'?'Admin':'Pengguna'}</td><td>${u.role==='admin'?'—':html`<button class="btn btn-sm admin-user-action" data-id="${u.id}" data-suspended="${u.suspended}">${u.suspended?'Pulihkan akaun':'Gantung akaun'}</button>`}</td></tr>`)}</tbody></table>`,items);
 for(const b of $$('.admin-user-action',root)) b.addEventListener('click',()=>{
  const action=b.dataset.suspended==='true'?'unsuspend':'suspend',label=action==='suspend'?'Gantung akaun':'Pulihkan akaun';
  const form=el(html`<form class="form"><p>${label} ini? Tindakan direkodkan dalam log moderasi.</p><label class="field"><span>Sebab / catatan</span><textarea name="reason" maxlength="300" required></textarea></label><div class="btn-row end"><button type="button" class="btn cancel">Batal</button><button class="btn btn-primary">${label}</button></div><p class="small muted result" role="status"></p></form>`),m=modal(form,{title:label});
  $('.cancel',form).addEventListener('click',()=>m.close());
  form.addEventListener('submit',async e=>{e.preventDefault();const submit=$('.btn-primary',form);submit.disabled=true;try{const reason=form.reason.value.trim();if(!reason)throw new Error('Isi sebab dahulu.');await api.post(`/api/admin/users/${b.dataset.id}/${action}`,{reason,note:reason});m.close();toast('Status akaun disimpan','success');refresh();}catch(ex){$('.result',form).textContent=ex.message;submit.disabled=false;}});
 });
}
export async function renderRecentVideos(body) {
 const {items}=await api.get('/api/admin/recent-videos');
 const root=searchable(body,'Video terkini','Sehingga 100 video terbaharu, termasuk video privat dan disembunyikan.',html`<table class="posts"><thead><tr><th>Video / pemilik</th><th>Dimuat naik (MY)</th><th>Akses</th><th>Like / komen</th><th>Moderasi</th></tr></thead><tbody>${items.map(v=>html`<tr><td><strong>${v.caption||'(Tiada kapsyen)'}</strong><br><a href="/@${v.owner}">@${v.owner}</a>${v.privacy==='public'&&!v.hidden?html` · <a href="/?v=${v.id}">Buka video</a>`:''}</td><td>${date(v.createdAt)}</td><td>${v.privacy==='public'?'Awam':'Terhad'}${v.hidden?' · Disembunyikan':''}</td><td>${number(v.likes)} / ${number(v.comments)}</td><td><button class="btn btn-sm admin-video-action" data-id="${v.id}" data-hidden="${v.hidden}">${v.hidden?'Pulihkan':'Sembunyikan'}</button></td></tr>`)}</tbody></table>`,items);
 for(const b of $$('.admin-video-action',root)) b.addEventListener('click',()=>{
  const action=b.dataset.hidden==='true'?'unhide':'hide',label=action==='hide'?'Sembunyikan video':'Pulihkan video';
  const form=el(html`<form class="form"><p>${label} ini pada aplikasi Tiotik?</p><label class="field"><span>Catatan moderasi</span><textarea name="note" maxlength="300" required></textarea></label><div class="btn-row end"><button type="button" class="btn cancel">Batal</button><button class="btn btn-primary">${label}</button></div><p class="small muted result" role="status"></p></form>`),m=modal(form,{title:label});
  $('.cancel',form).addEventListener('click',()=>m.close());
  form.addEventListener('submit',async e=>{e.preventDefault();const submit=$('button[type="submit"]',form)||$('.btn-primary',form);submit.disabled=true;try{await api.post(`/api/admin/videos/${b.dataset.id}/${action}`,{note:form.note.value.trim()});m.close();toast('Moderasi disimpan','success');refresh();}catch(ex){$('.result',form).textContent=ex.message;submit.disabled=false;}});
 });
}
