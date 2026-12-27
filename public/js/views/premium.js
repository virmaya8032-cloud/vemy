import{api,store}from'../api.js';
import{html,el,$,$$,timeAgo,fmtCount,toast,modal}from'../ui.js';
import{videoGrid}from'../components/grid.js';
import{icons}from'../icons.js';
import{loginRequired}from'./upload.js';
const count=n=>new Intl.NumberFormat('ms-MY').format(Number(n)||0);
function heading(eyebrow,title,description,actions){return html`<header class="premium-heading"><div><span class="premium-eyebrow">${eyebrow}</span><h1>${title}</h1><p>${description}</p></div><div class="btn-row">${actions}</div></header>`;}
export async function premiumStudioView(){
 if(!store.me)return loginRequired('Log masuk untuk melihat Creator Studio anda.');
 const {items,totals}=await api.get('/api/studio');
 const recent=[...items].sort((a,b)=>b.createdAt-a.createdAt).slice(0,7);
 const max=Math.max(1,...recent.map(v=>v.stats.views));
 const root=el(html`<div class="page page-wide premium-page creator-premium">
 ${heading('T I O T I K / CREATOR STUDIO',`Ruang pencipta anda`,'Cipta, semak prestasi dan urus video dalam satu ruang.',html`<a class="btn" href="/library">${icons.bookmark} Pustaka</a><a class="btn btn-primary" href="/upload">${icons.plusSmall} Video baharu</a>`)}
 <div class="premium-metrics">${[['Tontonan',totals.views,icons.play],['Likes',totals.likes,icons.heart],['Komen',totals.comments,icons.comment],['Pengikut',totals.followers,icons.users]].map(([label,n,icon])=>html`<article class="premium-metric"><span class="metric-top">${icon}${label}</span><strong>${count(n)}</strong><small>${label==='Pengikut'?'Jumlah pengikut semasa':'Daripada video yang dimuatkan'}</small></article>`)}</div>
 <div class="premium-two"><section class="premium-card"><div class="premium-section-head"><div><span class="premium-eyebrow">CONTENT PERFORMANCE</span><h2>Video terkini anda</h2></div><span class="premium-tag">${items.length} video dimuatkan</span></div>
 ${recent.length?html`<div class="premium-bars" aria-label="Tontonan sehingga tujuh video terkini">${recent.map(v=>html`<a href="/@${v.author.username}/video/${v.id}" class="premium-bar-row"><span>${v.caption||'Video tanpa kapsyen'}</span><div class="premium-track"><span data-width="${Math.max(0,(v.stats.views/max)*100).toFixed(1)}"></span></div><strong>${count(v.stats.views)}</strong></a>`)}</div>`:html`<div class="premium-empty">${icons.upload}<h3>Kisah anda bermula di sini</h3><p>Muat naik video pertama untuk melihat prestasinya.</p><a class="btn btn-primary" href="/upload">Cipta video pertama</a></div>`}
 <p class="premium-note">Graf ini membandingkan jumlah tontonan video, mengikut video terbaharu. Kiraan tontonan aplikasi berdasarkan pengguna yang log masuk.</p></section>
 <aside class="premium-card premium-shortcuts"><span class="premium-eyebrow">YOUR WORKSPACE</span><h2>Teruskan dari sini</h2>${[['/upload',icons.upload,'Cipta & muat naik','Kamera, editor dan video anda'],['/library',icons.bookmark,'Pustaka peribadi','Saved, Reposts dan sejarah tontonan'],['/messages',icons.message,'Perbualan','Buka mesej anda'],['/setting',icons.settings||icons.user,'Tetapan akaun','Privasi dan kawalan akaun']].map(([url,icon,title,sub])=>html`<a href="${url}"><i>${icon}</i><span><strong>${title}</strong><small>${sub}</small></span><b>↗</b></a>`)}</aside></div>
 <section class="premium-card"><div class="premium-section-head"><div><span class="premium-eyebrow">YOUR CONTENT</span><h2>Pustaka video</h2></div><a href="/@${store.me.username}">Lihat profil ↗</a></div><div class="premium-content-grid"></div><p class="premium-note">Ringkasan berdasarkan sehingga 300 video terbaharu yang boleh diakses. Urus kapsyen dan privasi di <a href="/studio/manage">Pengurusan video</a>.</p></section>
 </div>`);
 // Widths are assigned as DOM styles (compatible with the site's script CSP).
 for(const bar of $$('[data-width]',root))bar.style.width=`${bar.dataset.width}%`;
 const box=$('.premium-content-grid',root);
 if(items.length)box.append(videoGrid(items.slice(0,12),{metric:'views',showAuthor:false}));
 else box.append(el('<p class="premium-note">Video yang diterbitkan akan muncul di sini.</p>'));
 return{el:root};
}
export async function libraryView({query}){
 if(!store.me)return loginRequired('Log masuk untuk membuka pustaka peribadi anda.');
 const tab=['saved','reposts','history'].includes(query.tab)?query.tab:'saved';
 const title={saved:'Video yang disimpan',reposts:'Reposts anda',history:'Sejarah tontonan'}[tab];
 const data=await api.get(tab==='history'?'/api/me/history':`/api/users/${store.me.username}/videos?tab=${tab==='saved'?'favorites':'reposts'}`);
 const items=data.items||[];
 const root=el(html`<div class="page page-wide premium-page premium-library">
 ${heading('T I O T I K / YOUR LIBRARY','Semua pilihan anda', 'Temui semula video yang anda suka dan pernah tonton.',html`<a class="btn" href="/studio">${icons.chart} Creator Studio</a>`)}
 <nav class="premium-library-tabs" aria-label="Pustaka">${[['saved','Saved',icons.bookmark],['reposts','Reposts',icons.repost],['history','History',icons.timer]].map(([key,label,icon])=>html`<a href="/library?tab=${key}" aria-current="${key===tab?'page':'false'}">${icon}${label}</a>`)}</nav>
 <section class="premium-card"><div class="premium-section-head"><div><h2>${title}</h2><p class="premium-note">${items.length} video boleh diakses${tab==='history'?' · sehingga 100 tontonan terkini':''}</p></div>${tab==='history'&&items.length?html`<button type="button" class="btn btn-sm history-clear">Kosongkan sejarah terkini</button>`:''}</div><div class="library-grid"></div></section>
 </div>`);
 const grid=$('.library-grid',root);
 if(items.length)grid.append(videoGrid(items,{metric:'views',showAuthor:true}));
 else grid.append(el(html`<div class="premium-empty">${tab==='history'?icons.timer:icons.bookmark}<h3>Belum ada video di sini</h3><p>${tab==='saved'?'Tekan ikon Save pada video untuk menyimpannya.':tab==='reposts'?'Buka Share pada video awam dan pilih Repost.':'Video yang anda tonton semasa log masuk akan muncul di sini.'}</p><a class="btn btn-primary" href="/">Temui video</a></div>`));
 $('.history-clear',root)?.addEventListener('click',()=>{
  const box=el('<div class="form"><p>Kosongkan sehingga 100 rekod tontonan terkini? Tindakan ini tidak memadam video.</p><div class="btn-row end"><button class="btn cancel">Batal</button><button class="btn btn-primary confirm">Kosongkan</button></div><p class="form-error" role="status"></p></div>');const m=modal(box,{title:'Kosongkan sejarah'});
  $('.cancel',box).addEventListener('click',()=>m.close());$('.confirm',box).addEventListener('click',async e=>{e.currentTarget.disabled=true;try{await api.del('/api/me/history');m.close();location.reload();}catch(ex){$('.form-error',box).textContent=ex.message;e.currentTarget.disabled=false;}});
 });
 return{el:root};
}
