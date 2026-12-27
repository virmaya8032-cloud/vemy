import { store } from '../api.js';
import { html, el, $, $$ } from '../ui.js';
import { icons } from '../icons.js';

export function attachUploadStudio(root, limits) {
  const content=el('<div class="up-workspace"></div>');
  content.append(...root.childNodes);
  const top=el(html`<header class="up-studio-top"><a href="/">${icons.logo}${icons.wordmark} <span>Studio</span></a><button type="button" class="btn up-layout-toggle">Paparan asal</button></header>`);
  const nav=el(html`<aside class="up-studio-nav"><a class="btn btn-primary" href="/upload">${icons.upload} Upload</a><small>MANAGE</small><a href="/studio">${icons.home} Home &amp; Analytics</a><a href="/@${store.me.username}">${icons.tiles} Posts / Profile</a><a href="/inbox">${icons.inbox} Activity</a><small>CREATE</small><button type="button" class="up-camera-link">${icons.camera} Record with camera</button><a href="/">Back to Tiotik</a></aside>`);
  const tips=el(html`<div class="up-specs"><div><strong>Size and duration</strong><span>Maximum ${Math.round(limits.videoBytes/1024/1024)} MB · ${Math.round(limits.videoSeconds/60)} minutes</span></div><div><strong>File formats</strong><span>MP4, WebM, MOV</span></div><div><strong>Video layout</strong><span>Vertical 9:16 recommended</span></div><div><strong>Your upload</strong><span>Choose a video, then edit its cover, caption and privacy.</span></div></div>`);
  $('.up-grid',content).after(tips);
  root.append(top,nav,content);
  root.classList.add('upload-upgraded');
  let studio=true;
  try { studio=localStorage.getItem('tiotik-upload-layout')!=='original'; } catch {}
  function apply(){
    root.classList.toggle('upload-studio',studio);
    $('.up-layout-toggle',top).textContent=studio?'Paparan asal':'Paparan Studio';
    try { localStorage.setItem('tiotik-upload-layout',studio?'studio':'original'); } catch {}
  }
  $('.up-layout-toggle',top).addEventListener('click',()=>{studio=!studio;apply();});
  $('.up-camera-link',nav).addEventListener('click',()=>$('.up-record',root).click());
  function sync(){root.classList.toggle('up-has-video',!$('.up-preview',root).hidden);}
  const watch=new MutationObserver(sync);
  watch.observe($('.up-preview',root),{attributes:true,attributeFilter:['hidden']});
  apply(); sync();
  return ()=>watch.disconnect();
}

export function installNotificationPanel(inboxView) {
  for (const a of document.querySelectorAll('.side-nav > a')) {
    const label=a.querySelector('span')?.textContent;
    if(label){a.setAttribute('aria-label',label);a.title=label;}
  }
  let panel=null, serial=0, result=null, opener=null;
  const close=({focus=false}={})=>{
    serial++; result?.destroy?.(); result=null; panel?.remove();panel=null;
    document.querySelector('.shell')?.classList.remove('notifications-open');
    if(focus && opener?.isConnected) opener.focus();
  };
  async function show(type='all', trigger=null){
    opener=trigger || opener;
    if(!panel){
      panel=el('<aside class="notifications-panel" aria-label="Notifications"><div class="np-head"><h2>Notifications</h2><button type="button" class="icon-btn np-close" aria-label="Close notifications">×</button></div><div class="np-content"></div></aside>');
      document.querySelector('.shell').append(panel);
      document.querySelector('.shell').classList.add('notifications-open');
      $('.np-close',panel).addEventListener('click',()=>close({focus:true}));
      $('.np-close',panel).focus();
    }
    const token=++serial, content=$('.np-content',panel);
    result?.destroy?.();result=null;
    content.replaceChildren(el('<div class="spinner" aria-label="Loading notifications"></div>'));
    try {
      const view=await inboxView({query:{type}});
      if(token!==serial){view?.destroy?.();return;}
      result=view;
      content.replaceChildren(view.el); view.mounted?.();
    } catch(ex){if(token===serial){const p=el('<p class="empty small"></p>');p.textContent=ex.message;content.replaceChildren(p);}}
  }
  document.addEventListener('click',(e)=>{
    if(e.defaultPrevented||e.button!==0||e.ctrlKey||e.metaKey||e.shiftKey||e.altKey)return;
    if(e.target.closest('.nav-more')) { close(); return; }
    const a=e.target.closest('a[href]');if(!a)return;
    const u=new URL(a.href,location.href);
    if(u.origin!==location.origin||a.target==='_blank'||a.hasAttribute('download'))return;
    if(u.pathname==='/inbox'&&store.me&&!document.querySelector('.upload-studio, .settings-page')&&matchMedia('(min-width: 1001px)').matches){
      e.preventDefault();
      if(panel&&!panel.contains(a)&&!u.search)close({focus:true});else show(u.searchParams.get('type')||'all',a);
    }else if(panel)close();
  },true);
  document.addEventListener('keydown',(e)=>{if(e.key==='Escape'&&panel){e.preventDefault();close({focus:true});}});
  window.addEventListener('popstate',()=>close());
  const media=matchMedia('(min-width: 1001px)');media.addEventListener('change',()=>close());
  store.subscribe?.(()=>{if(!store.me)close();});
}
