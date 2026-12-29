// Abre as ferramentas direto, sem senha. O pacote é lido uma vez e servido ao navegador pelo sw.js.
const base=new URL('.',import.meta.url),status=document.getElementById('status'),abertura=document.getElementById('abertura'),workspace=document.getElementById('workspace'),frame=document.getElementById('app');
const ROTAS=['auditoria','recuperacao','estudo-economico','reestruturacao-passivo','analisador-xml'];
const frames=new Map();
let bundleFiles=null;
function send(message){return new Promise((resolve,reject)=>{const channel=new MessageChannel();channel.port1.onmessage=e=>e.data.error?reject(Error(e.data.error)):resolve(e.data);navigator.serviceWorker.controller.postMessage(message,[channel.port2]);});}
async function route(){await send({type:'unlock',files:bundleFiles});const requested=location.hash.slice(1);const name=ROTAS.includes(requested)?requested:'hub';let target=frames.get(name);if(!target){target=frames.size?document.createElement('iframe'):frame;target.title='C&S Estratégia · '+name;target.src=new URL('_app/'+name+'/index.html',base);if(target!==frame)workspace.append(target);frames.set(name,target);}for(const [key,view] of frames)view.hidden=key!==name;for(const link of workspace.querySelectorAll('a[href^="#"]'))link.classList?.toggle('ativo',link.hash==='#'+name);}
async function open(){
 if(!navigator.serviceWorker)throw Error('Este navegador não abre as ferramentas. Use o Chrome ou o Edge, fora da janela anônima.');
 await navigator.serviceWorker.register(new URL('sw.js',base),{scope:base.pathname,updateViaCache:'none'});
 await navigator.serviceWorker.ready;
 if(!navigator.serviceWorker.controller)await new Promise(resolve=>navigator.serviceWorker.addEventListener('controllerchange',resolve,{once:true}));
 const res=await fetch(new URL('payload.json',base),{cache:'no-store'});if(!res.ok)throw Error('Distribuição indisponível. Tente recarregar.');
 const pack=await res.json();if(pack.format!=='CS-PAGES'||!pack.files)throw Error('O Hub está sendo atualizado. Recarregue em alguns minutos.');
 bundleFiles=pack.files;await route();
 abertura.hidden=true;workspace.hidden=false;document.title='HUB C&S Estratégia';
}
navigator.serviceWorker?.addEventListener('message',event=>{if(event.data?.type==='cs-hydrate'&&bundleFiles)send({type:'unlock',files:bundleFiles});});
window.addEventListener('hashchange',()=>{if(bundleFiles)route();});
function navigate(name){if(!bundleFiles)return;if(location.hash==='#'+name)return route();location.hash=name;}
for(const link of workspace.querySelectorAll('a[href^="#"]'))link.addEventListener('click',event=>{if(!bundleFiles)return;event.preventDefault();navigate(link.hash.slice(1));});
window.addEventListener('message',event=>{if(event.origin===location.origin&&event.data?.type==='cs-route')navigate(event.data.route);});
// Abrir um trabalho da Memória leva à ferramenta dele; no Analisador XML, também à aba certa.
window.addEventListener('cs-memoria-rota',event=>{const {rota,aba}=event.detail;navigate(rota);if(!aba)return;let voltas=0;const relogio=setInterval(()=>{const botao=frames.get(rota)?.contentDocument?.querySelector('[data-module="'+aba+'"]');if(botao){botao.click();clearInterval(relogio);}else if(++voltas>100)clearInterval(relogio);},100);});
open().catch(error=>{status.textContent=error.message;});
