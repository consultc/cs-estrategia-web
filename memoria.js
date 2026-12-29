// Memória das ferramentas.
// 1) Neste computador: cada trabalho é guardado sozinho no navegador (IndexedDB).
// 2) Banco de dados da equipe: a mesma cópia vai para uma pasta do servidor do escritório,
//    escolhida uma vez por computador. Nada passa pela internet.
// Cada gravação cria um arquivo novo no formato da própria ferramenta; versões dos outros nunca são alteradas.
(() => {
'use strict';
const BANCO = 'cs-memoria', MARCA = 'C&S Estratégia', IDENT = 'banco-de-dados.json';
const FERRAMENTAS = {
  'auditoria': {nome: 'Auditoria', ext: 'csauditoria', rota: 'auditoria'},
  'recuperacao': {nome: 'Recuperação de Créditos', ext: 'json', rota: 'recuperacao'},
  'estudo-economico': {nome: 'Estudo Econômico', ext: 'cseconomic', rota: 'estudo-economico'},
  'reestruturacao-passivo': {nome: 'Reestruturação do Passivo', ext: 'cspassivo', rota: 'reestruturacao-passivo'},
  'xml-fiscal': {nome: 'Analisador XML · Análise fiscal', ext: 'json', rota: 'analisador-xml', aba: 'fiscal'},
  'xml-reforma': {nome: 'Analisador XML · Reforma', ext: 'json', rota: 'analisador-xml', aba: 'reforma'},
};
const SESSAO = Math.random().toString(36).slice(2, 8);
const LOCAL_VERSOES = 8, LOCAL_BYTES = 250 * 1024 * 1024, NOVA_VERSAO_MS = 2 * 3600000;
const adaptadores = new Map(), esperas = new Map(), relogios = new Map(), recemAbertos = new Map();
let pasta = null, situacao = 'local', quem = '', painel = null, gravando = Promise.resolve(), chaveAntiga = null, ultimoErro = '';

/* ---------- banco do navegador ---------- */
const banco = new Promise((ok, erro) => {
  const q = indexedDB.open(BANCO, 1);
  q.onupgradeneeded = () => { q.result.createObjectStore('registros', {keyPath: 'id'}); q.result.createObjectStore('config'); };
  q.onsuccess = () => ok(q.result); q.onerror = () => erro(q.error);
});
banco.catch(() => {});
async function idb(loja, modo, acao) {
  const db = await banco;
  return new Promise((ok, erro) => {
    const t = db.transaction(loja, modo), r = acao(t.objectStore(loja));
    t.oncomplete = () => ok(r?.result); t.onerror = () => erro(t.error); t.onabort = () => erro(t.error || Error('Gravação cancelada.'));
  });
}
const config = {ler: k => idb('config', 'readonly', s => s.get(k)), gravar: (k, v) => idb('config', 'readwrite', s => s.put(v, k))};
const registros = () => idb('registros', 'readonly', s => s.getAll()).then(r => r || []);

/* ---------- textos e nomes ---------- */
const digitos = v => String(v || '').replace(/[^0-9A-Za-z]/g, '').toUpperCase();
const cnpjValido = v => /^[0-9A-Z]{12}\d{2}$/.test(digitos(v));
const limpo = v => String(v || '').normalize('NFC').replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').replace(/[. ]+$/, '').trim();
const dois = n => String(n).padStart(2, '0');
const carimbo = d => `${d.getFullYear()}-${dois(d.getMonth() + 1)}-${dois(d.getDate())} ${dois(d.getHours())}h${dois(d.getMinutes())}m${dois(d.getSeconds())}`;
const quandoTexto = d => d ? `${dois(d.getDate())}/${dois(d.getMonth() + 1)}/${d.getFullYear()} às ${dois(d.getHours())}:${dois(d.getMinutes())}` : '';
const cnpjTexto = v => { const d = digitos(v); return d.length === 14 ? `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}` : ''; };
const NOME_ARQUIVO = /^(\d{4})-(\d{2})-(\d{2}) (\d{2})h(\d{2})m(\d{2}) (.+)\.([a-z]+)$/;
function lerNome(nome) {
  const m = NOME_ARQUIVO.exec(nome); if (!m) return null;
  return {quando: new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]), quem: m[7].replace(/ \([a-z0-9]{6}\)$/, ''), ext: m[8]};
}

/* ---------- pasta da equipe ---------- */
async function pastaEmpresa(cnpj, empresa, criar) {
  const raiz = await pasta.getDirectoryHandle('empresas', {create: criar});
  for await (const [nome, item] of raiz.entries()) if (item.kind === 'directory' && nome.startsWith(cnpj)) return item;
  if (!criar) return null;
  return raiz.getDirectoryHandle(limpo(`${cnpj} - ${limpo(empresa).slice(0, 80) || 'Empresa'}`), {create: true});
}
async function existe(dir, nome) { try { await dir.getFileHandle(nome); return true; } catch { return false; } }
async function gravarArquivo(dir, nome, conteudo) {
  const w = await (await dir.getFileHandle(nome, {create: true})).createWritable();
  try { await w.write(conteudo); await w.close(); } catch (e) { try { await w.abort(); } catch { /* já encerrado */ } throw e; }
  const gravado = await (await dir.getFileHandle(nome)).getFile();
  const esperado = typeof conteudo === 'string' ? new Blob([conteudo]).size : conteudo.size;
  if (gravado.size !== esperado) throw Error('O arquivo não foi gravado por inteiro no banco de dados.');
}
async function enviar(reg) {
  if (situacao !== 'equipe' || !cnpjValido(reg.cnpj)) return false;
  const f = FERRAMENTAS[reg.ferramenta];
  const dir = await (await pastaEmpresa(digitos(reg.cnpj), reg.empresa, true)).getDirectoryHandle(reg.ferramenta, {create: true});
  const base = `${carimbo(new Date(reg.quando))} ${limpo(quem || 'sem nome').slice(0, 40)}`;
  let nome = `${base}.${f.ext}`;
  if (nome !== reg.arquivo && await existe(dir, nome)) nome = `${base} (${SESSAO}).${f.ext}`;
  await gravarArquivo(dir, nome, reg.conteudo);
  // Só a cópia anterior desta mesma sessão é trocada; o resto do histórico fica.
  if (reg.arquivo && reg.arquivo !== nome && reg.sessao === SESSAO) { try { await dir.removeEntry(reg.arquivo); } catch { /* segue com as duas */ } }
  reg.arquivo = nome; reg.enviado = true;
  await idb('registros', 'readwrite', s => s.put(reg));
  return true;
}
async function enviarPendentes() {
  let falhou = 0;
  for (const reg of (await registros()).filter(r => !r.enviado && cnpjValido(r.cnpj)).sort((a, b) => a.quando.localeCompare(b.quando))) {
    try { await enviar(reg); } catch (e) { falhou++; ultimoErro = e.message; }
  }
  if (!falhou) ultimoErro = '';
  pintar();
}
async function usar(handle, criar) {
  let ident = null;
  try { ident = JSON.parse(await (await (await handle.getFileHandle(IDENT)).getFile()).text()); } catch { /* pasta nova */ }
  if (ident && ident.marca !== MARCA) throw Error(`Esta pasta é o banco de dados de ${ident.marca}. Escolha a pasta de ${MARCA}.`);
  if (!ident) {
    if (!criar) throw Error('A pasta do banco de dados mudou de lugar. Escolha a pasta de novo.');
    if (!await perguntar('Criar o banco de dados aqui?', `A pasta "${handle.name}" ainda não é o banco de dados da equipe. Se o escritório já tem um, cancele e escolha a pasta certa.`, 'Criar aqui')) return false;
    await gravarArquivo(handle, IDENT, JSON.stringify({formato: 'cs-banco', versao: 1, marca: MARCA, criado: new Date().toISOString()}, null, 1));
    await handle.getDirectoryHandle('empresas', {create: true});
  }
  pasta = handle; situacao = 'equipe'; ultimoErro = '';
  await config.gravar('pasta', handle);
  pintar();
  gravando = gravando.then(enviarPendentes, enviarPendentes);
  avisarFerramentas();
  return true;
}
async function escolherPasta() {
  if (!window.showDirectoryPicker) throw Error('Para ligar o banco de dados da equipe, abra o Hub no Chrome ou no Edge.');
  let handle;
  try { handle = await window.showDirectoryPicker({id: 'cs-memoria', mode: 'readwrite'}); }
  catch (e) { if (e.name === 'AbortError') return false; throw e; }
  return usar(handle, true);
}
async function reativar() {
  const handle = await config.ler('pasta');
  if (!handle) return escolherPasta();
  if (await handle.requestPermission({mode: 'readwrite'}) !== 'granted') return false;
  return usar(handle, false);
}
// Quem já tem trabalho salvo na ferramenta manda tudo para o banco quando ele é ligado.
function avisarFerramentas() { for (const a of adaptadores.values()) try { a.sincronizar?.(); } catch { /* a ferramenta tenta de novo ao abrir */ } }

/* ---------- guardar ---------- */
function registrar(ferramenta, meta, obter, espera = 2500) {
  if (!FERRAMENTAS[ferramenta]) throw Error('Ferramenta desconhecida: ' + ferramenta);
  const chave = ferramenta + '|' + (meta.chave || digitos(meta.cnpj) || 'rascunho');
  clearTimeout(relogios.get(chave));
  relogios.set(chave, setTimeout(() => {
    relogios.delete(chave);
    gravando = gravando.then(() => guardar(ferramenta, chave, meta, obter)).catch(e => { ultimoErro = e.message; pintar(); });
  }, espera));
}
async function guardar(ferramenta, chave, meta, obter) {
  const marcas = await config.ler('marcas') || {}, assinatura = String(meta.assinatura || '');
  const aberto = recemAbertos.get(ferramenta);
  if (aberto && Date.now() - aberto.em < 90000 && (!aberto.cnpj || aberto.cnpj === digitos(meta.cnpj))) {
    // O que acabou de vir da memória não volta para ela sem mudança.
    recemAbertos.delete(ferramenta); marcas[chave] = assinatura; await config.gravar('marcas', marcas); return;
  }
  if (assinatura && marcas[chave] === assinatura) return;
  const dado = await obter(); if (!dado) return;
  const conteudo = dado instanceof Blob ? dado : new Blob([dado]);
  const todos = (await registros()).filter(r => r.chave === chave).sort((a, b) => b.quando.localeCompare(a.quando));
  const agora = new Date(), atual = todos[0];
  const mesma = atual && atual.sessao === SESSAO && agora - new Date(atual.inicio) < NOVA_VERSAO_MS ? atual : null;
  const reg = {id: mesma?.id || `${chave}|${agora.getTime()}|${SESSAO}`, chave, ferramenta, cnpj: digitos(meta.cnpj), empresa: limpo(meta.empresa),
    resumo: meta.resumo || '', quando: agora.toISOString(), inicio: mesma?.inicio || agora.toISOString(), quem, sessao: SESSAO, arquivo: mesma?.arquivo || '', enviado: false, conteudo};
  await idb('registros', 'readwrite', s => s.put(reg));
  marcas[chave] = assinatura; await config.gravar('marcas', marcas);
  let soma = conteudo.size, n = 1;
  for (const velho of todos) if (velho.id !== reg.id) {
    soma += velho.conteudo?.size || 0;
    if (++n > LOCAL_VERSOES || soma > LOCAL_BYTES) await idb('registros', 'readwrite', s => s.delete(velho.id));
  }
  if (situacao === 'equipe') { try { await enviar(reg); ultimoErro = ''; } catch (e) { ultimoErro = 'Guardado neste computador. O banco de dados não respondeu: ' + e.message; } }
  pintar();
}
async function ultimo(ferramenta) {
  return (await registros()).filter(r => r.ferramenta === ferramenta).sort((a, b) => b.quando.localeCompare(a.quando))[0] || null;
}

/* ---------- abrir ---------- */
function adaptador(ferramenta, acoes) {
  adaptadores.set(ferramenta, acoes);
  for (const ok of esperas.get(ferramenta) || []) ok(acoes);
  esperas.delete(ferramenta);
}
function esperarFerramenta(ferramenta) {
  if (adaptadores.has(ferramenta)) return Promise.resolve(adaptadores.get(ferramenta));
  return new Promise((ok, erro) => {
    const fila = esperas.get(ferramenta) || []; fila.push(ok); esperas.set(ferramenta, fila);
    setTimeout(() => erro(Error('A ferramenta demorou para abrir. Tente de novo.')), 180000);
  });
}
async function abrir(ferramenta, conteudo, meta) {
  const f = FERRAMENTAS[ferramenta];
  window.dispatchEvent(new CustomEvent('cs-memoria-rota', {detail: f}));
  const a = await esperarFerramenta(ferramenta);
  recemAbertos.set(ferramenta, {em: Date.now(), cnpj: digitos(meta.cnpj)});
  try { if (await a.abrir(conteudo, meta) === false) recemAbertos.delete(ferramenta); }
  catch (e) { recemAbertos.delete(ferramenta); throw e; }
}

/* ---------- bases de quando o Hub tinha senha ---------- */
const de64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function abrirBaseAntiga(valor, nome) {
  const tentar = async bits => crypto.subtle.decrypt({name: 'AES-GCM', iv: typeof valor.iv === 'string' ? de64(valor.iv) : valor.iv},
    await crypto.subtle.importKey('raw', bits, 'AES-GCM', false, ['decrypt']), valor.data);
  let salva = null; try { salva = JSON.parse(sessionStorage.getItem('cs-pages-key') || 'null'); } catch { /* sem sessão antiga */ }
  for (const bits of [chaveAntiga, salva?.salt === valor.salt ? de64(salva.key) : null]) if (bits) { try { const r = await tentar(bits); chaveAntiga = bits; return r; } catch { /* pede a senha */ } }
  return new Promise(ok => {
    const d = janela(`<h2>Seus estudos de antes estão guardados</h2><p>${esc(nome)}: a base deste navegador foi feita quando o Hub tinha senha. Digite a senha antiga uma última vez. Depois disso ela não é mais pedida.</p><form><label>Senha antiga<input type="password" autocomplete="current-password" required></label><p class="mem-erro" role="alert"></p><div class="mem-botoes"><button type="button" data-zero class="mem-leve">Não tenho a senha</button><button class="mem-forte">Abrir meus estudos</button></div></form>`, () => false);
    const erro = d.querySelector('.mem-erro'), campo = d.querySelector('input'), botao = d.querySelector('.mem-forte');
    d.querySelector('form').onsubmit = async e => {
      e.preventDefault(); botao.disabled = true; erro.textContent = '';
      try {
        const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(campo.value), 'PBKDF2', false, ['deriveBits']);
        const bits = new Uint8Array(await crypto.subtle.deriveBits({name: 'PBKDF2', salt: de64(valor.salt), iterations: valor.iterations || 600000, hash: 'SHA-256'}, material, 256));
        const aberta = await tentar(bits); chaveAntiga = bits; d.fechar(); ok(aberta);
      } catch { erro.textContent = 'Senha incorreta. Confira e tente de novo.'; campo.select(); }
      botao.disabled = false;
    };
    d.querySelector('[data-zero]').onclick = async () => {
      if (await perguntar('Começar com a base vazia?', 'Os estudos antigos continuam guardados neste navegador, fechados. Eles só abrem com a senha antiga.', 'Começar vazia')) { d.fechar(); ok(null); }
    };
  });
}

/* ---------- telas ---------- */
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
function janela(html, aoCancelar) {
  const d = document.createElement('dialog'); d.className = 'mem-janela'; d.innerHTML = html;
  d.fechar = () => { d.close(); d.remove(); };
  d.addEventListener('cancel', e => { e.preventDefault(); if (aoCancelar() !== false) d.fechar(); });
  document.body.append(d); d.showModal(); return d;
}
function perguntar(titulo, texto, sim) {
  return new Promise(ok => {
    const d = janela(`<h2>${esc(titulo)}</h2><p>${esc(texto)}</p><div class="mem-botoes"><button type="button" data-n class="mem-leve">Cancelar</button><button type="button" data-s class="mem-forte">${esc(sim)}</button></div>`, () => ok(false));
    d.querySelector('[data-n]').onclick = () => { d.fechar(); ok(false); };
    d.querySelector('[data-s]').onclick = () => { d.fechar(); ok(true); };
  });
}
const ROTULO = {equipe: 'Memória da equipe', pausada: 'Reativar memória', local: 'Memória'};
function pintar() {
  const b = document.getElementById('memoria'); if (!b) return;
  b.dataset.situacao = ultimoErro ? 'erro' : situacao;
  b.querySelector('span').textContent = ROTULO[situacao];
  b.title = ultimoErro || (situacao === 'equipe' ? 'Tudo o que você faz vai para o banco de dados da equipe.' : situacao === 'pausada' ? 'O navegador precisa da sua autorização para voltar a usar a pasta.' : 'Guardando só neste computador.');
  if (painel && !painel.hidden) desenharTopo();
}
const comErro = acao => async (...a) => { const e = painel.querySelector('.mem-erro'); e.textContent = ''; try { return await acao(...a); } catch (x) { e.textContent = x.message; } };
function desenharTopo() {
  const topo = painel.querySelector('.mem-topo');
  const frase = situacao === 'equipe' ? `<b>Ligada ao banco de dados da equipe</b><p>Pasta "${esc(pasta.name)}". Cada trabalho com CNPJ vai para lá sozinho e abre em qualquer computador ligado à mesma pasta.</p><button type="button" data-escolher class="mem-leve">Trocar a pasta</button>`
    : situacao === 'pausada' ? `<b>Falta a sua autorização</b><p>O navegador pede de novo depois de fechado. Na janela que abrir, escolha a opção de permitir em todas as visitas.</p><button type="button" data-reativar class="mem-forte">Reativar</button>`
    : `<b>Guardando só neste computador</b><p>Para a equipe toda ver os mesmos estudos, escolha uma vez a pasta "HUB Estratégia - Banco de Dados", no servidor do escritório.</p><button type="button" data-escolher class="mem-forte">Ligar à pasta da equipe</button>`;
  topo.innerHTML = frase + (ultimoErro ? `<p class="mem-aviso">${esc(ultimoErro)}</p>` : '');
  topo.dataset.situacao = situacao;
  topo.querySelector('[data-escolher]')?.addEventListener('click', comErro(async () => { if (await escolherPasta()) listar(); }));
  topo.querySelector('[data-reativar]')?.addEventListener('click', comErro(async () => { if (await reativar()) listar(); }));
}
async function empresas() {
  const mapa = new Map(), chaveDe = r => cnpjValido(r.cnpj) ? r.cnpj : 'rascunhos';
  for (const r of await registros()) {
    const k = chaveDe(r), e = mapa.get(k) || {cnpj: k === 'rascunhos' ? '' : k, nome: k === 'rascunhos' ? 'Rascunhos sem CNPJ' : r.empresa || 'Empresa', locais: []};
    e.locais.push(r); mapa.set(k, e);
  }
  if (situacao === 'equipe') {
    const raiz = await pasta.getDirectoryHandle('empresas', {create: true});
    for await (const [nome, item] of raiz.entries()) {
      const m = item.kind === 'directory' && /^([0-9A-Z]{12}\d{2}) - (.+)$/.exec(nome); if (!m) continue;
      const e = mapa.get(m[1]) || {cnpj: m[1], locais: []}; e.nome = m[2]; e.dir = item; mapa.set(m[1], e);
    }
  }
  return [...mapa.values()].sort((a, b) => !a.cnpj - !b.cnpj || a.nome.localeCompare(b.nome, 'pt-BR'));
}
async function versoes(e) {
  const lista = [], nomes = new Set();
  if (e.dir) for (const id of Object.keys(FERRAMENTAS)) {
    let dir; try { dir = await e.dir.getDirectoryHandle(id); } catch { continue; }
    for await (const [nome, item] of dir.entries()) {
      const n = item.kind === 'file' && lerNome(nome); if (!n) continue;
      nomes.add(id + '/' + nome); lista.push({ferramenta: id, quando: n.quando, quem: n.quem, origem: 'equipe', ler: () => item.getFile()});
    }
  }
  for (const r of e.locais) if (!r.arquivo || !nomes.has(r.ferramenta + '/' + r.arquivo))
    lista.push({ferramenta: r.ferramenta, quando: new Date(r.quando), quem: r.quem, resumo: r.resumo, origem: 'local', ler: async () => r.conteudo});
  return lista.sort((a, b) => b.quando - a.quando);
}
let rodada = 0;
async function listar() {
  const alvo = painel.querySelector('.mem-lista'), vez = ++rodada;
  let todas; try { todas = await empresas(); } catch (e) { painel.querySelector('.mem-erro').textContent = 'Não consegui ler o banco de dados: ' + e.message; todas = []; }
  if (vez !== rodada) return;
  const filtrar = () => {
    const t = painel.querySelector('.mem-busca').value.trim().toLocaleLowerCase('pt-BR'), n = digitos(t);
    const vistas = todas.filter(e => !t || e.nome.toLocaleLowerCase('pt-BR').includes(t) || (n && e.cnpj.includes(n)));
    alvo.replaceChildren(...vistas.map(cartao));
    if (!vistas.length) alvo.innerHTML = `<p class="mem-vazio">${todas.length ? 'Nenhuma empresa com esse nome ou CNPJ.' : 'Ainda não há nada guardado. Use uma ferramenta e o trabalho aparece aqui sozinho.'}</p>`;
  };
  painel.querySelector('.mem-busca').oninput = filtrar; filtrar();
}
function cartao(e) {
  const d = document.createElement('details'); d.className = 'mem-empresa';
  d.innerHTML = `<summary><b>${esc(e.nome)}</b><small>${esc(cnpjTexto(e.cnpj) || 'Preencha o CNPJ na ferramenta para enviar à equipe')}</small></summary><div class="mem-versoes"><p class="mem-vazio">Lendo…</p></div>`;
  d.addEventListener('toggle', comErro(async () => {
    if (!d.open || d.pronto) return; d.pronto = true;
    const lista = await versoes(e), alvo = d.querySelector('.mem-versoes'); alvo.replaceChildren();
    for (const id of Object.keys(FERRAMENTAS)) {
      const vs = lista.filter(v => v.ferramenta === id); if (!vs.length) continue;
      const grupo = document.createElement('section'); grupo.innerHTML = `<h3>${esc(FERRAMENTAS[id].nome)}</h3>`;
      vs.forEach((v, i) => {
        const linha = document.createElement('div'); linha.className = 'mem-versao'; linha.hidden = i > 2;
        linha.innerHTML = `<div><span>${esc(quandoTexto(v.quando))}</span><small>${esc([v.quem || 'sem nome', v.origem === 'local' ? 'só neste computador' : '', v.resumo].filter(Boolean).join(' · '))}</small></div><button type="button">Abrir</button>`;
        linha.querySelector('button').onclick = comErro(async ev => {
          const b = ev.currentTarget; b.disabled = true; b.textContent = 'Abrindo…';
          try { const c = await v.ler(); fecharPainel(); await abrir(id, c, {cnpj: e.cnpj, empresa: e.nome, quando: v.quando, quem: v.quem}); }
          catch (x) { mostrarPainel(); throw x; } finally { b.disabled = false; b.textContent = 'Abrir'; }
        });
        grupo.append(linha);
      });
      if (vs.length > 3) { const mais = document.createElement('button'); mais.type = 'button'; mais.className = 'mem-mais'; mais.textContent = `Ver as ${vs.length} versões`; mais.onclick = () => { grupo.querySelectorAll('.mem-versao').forEach(l => { l.hidden = false; }); mais.remove(); }; grupo.append(mais); }
      alvo.append(grupo);
    }
    if (!alvo.children.length) alvo.innerHTML = '<p class="mem-vazio">Nenhuma versão encontrada.</p>';
  }));
  return d;
}
function mostrarPainel() {
  if (!painel) {
    painel = document.createElement('aside'); painel.id = 'painel-memoria'; painel.setAttribute('aria-label', 'Memória das ferramentas');
    painel.innerHTML = `<header><h2>Memória</h2><button type="button" data-fechar aria-label="Fechar">×</button></header><div class="mem-topo"></div><label class="mem-quem">Seu nome, para a equipe saber quem fez<input maxlength="40" autocomplete="name" placeholder="Ex.: Ana"></label><p class="mem-erro" role="alert"></p><input class="mem-busca" type="search" placeholder="Buscar empresa ou CNPJ" aria-label="Buscar empresa ou CNPJ"><div class="mem-lista"></div>`;
    painel.querySelector('[data-fechar]').onclick = fecharPainel;
    painel.addEventListener('keydown', e => { if (e.key === 'Escape') fecharPainel(); });
    const campo = painel.querySelector('.mem-quem input');
    campo.onchange = async () => { quem = limpo(campo.value).slice(0, 40); await config.gravar('quem', quem); };
    document.body.append(painel);
  }
  painel.hidden = false; painel.querySelector('.mem-quem input').value = quem; desenharTopo(); listar();
  painel.querySelector('[data-fechar]').focus();
}
function fecharPainel() { if (painel) { painel.hidden = true; document.getElementById('memoria')?.focus(); } }

const pronto = (async () => {
  quem = await config.ler('quem') || '';
  const handle = await config.ler('pasta');
  if (handle) {
    if (await handle.queryPermission?.({mode: 'readwrite'}) !== 'granted') situacao = 'pausada';
    else try { await usar(handle, false); } catch (e) { situacao = 'pausada'; ultimoErro = e.message; }
  }
  pintar();
})().catch(e => { ultimoErro = 'A memória não abriu neste navegador: ' + e.message; pintar(); });

document.addEventListener('DOMContentLoaded', () => {
  const b = document.getElementById('memoria'); if (!b) return; pintar();
  b.onclick = async () => {
    if (painel && !painel.hidden) return fecharPainel();
    if (situacao === 'pausada') { try { await reativar(); } catch (e) { ultimoErro = e.message; pintar(); } }
    mostrarPainel();
  };
});

window.CSMemoria = {
  registrar, adaptador, abrir, ultimo, abrirBaseAntiga, quandoTexto, usar, pronto,
  estado: () => ({situacao, quem, erro: ultimoErro, pasta: pasta?.name || ''}),
  esperarGravacao: () => gravando,
  // Chaves de IA do escritório: ficam na pasta da equipe, nunca na página.
  async segredo(nome) {
    await pronto; if (situacao !== 'equipe') return null;
    try { return JSON.parse(await (await (await (await pasta.getDirectoryHandle('_config')).getFileHandle(nome + '.json')).getFile()).text()); } catch { return null; }
  },
};
})();
