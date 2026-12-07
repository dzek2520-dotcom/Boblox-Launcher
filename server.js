// BOBLOX: статика + API игр + WebSocket-комнаты. Без внешних зависимостей.
const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto'),zlib=require('zlib');
const PORT=process.env.PORT||3000,PUB=path.join(__dirname,'public'),DATA=process.env.DATA_DIR||path.join(__dirname,'data');
const GH=process.env.GITHUB_TOKEN,REPO=process.env.GITHUB_REPO; // необязательно: вечное хранение игр
fs.mkdirSync(DATA,{recursive:true});
const games=new Map(),rooms=new Map();
function loadDir(dir,builtin){if(!fs.existsSync(dir))return;for(const f of fs.readdirSync(dir))if(f.endsWith('.json'))try{const g=JSON.parse(fs.readFileSync(path.join(dir,f)));g.builtin=builtin;games.set(g.id,g)}catch(e){console.error('bad game',f)}}
const gh=(p,o={})=>fetch(`https://api.github.com/repos/${REPO}/contents/${p}`,{...o,headers:{authorization:'Bearer '+GH,'user-agent':'boblox',accept:'application/vnd.github+json'}});
async function ghLoad(){if(!GH||!REPO)return;try{const r=await gh('games');if(!r.ok)return;for(const f of await r.json()){const x=await gh(f.path);const j=await x.json();const g=JSON.parse(Buffer.from(j.content,'base64').toString()||(await(await fetch(j.download_url)).text()));games.set(g.id,g)}}catch(e){console.error('github load',e.message)}}
let ghQ=Promise.resolve();
function ghSave(id,g){if(!GH||!REPO)return;ghQ=ghQ.then(async()=>{const p=`games/${id}.json`,cur=await gh(p),sha=cur.ok?(await cur.json()).sha:undefined;if(!g&&!sha)return;
const r=await gh(p,{method:g?'PUT':'DELETE',body:JSON.stringify({message:'boblox '+id,sha,content:g?Buffer.from(JSON.stringify(g)).toString('base64'):undefined})});if(!r.ok)console.error('github save',r.status)}).catch(e=>console.error('github save',e.message))}

const clean=(s,n)=>String(s??'').replace(/[<>"'`&\\]/g,'').slice(0,n);
function cleanVal(v,d=0){if(typeof v=='string')return clean(v,60);if(typeof v=='number')return Number.isFinite(v)?v:0;if(typeof v=='boolean'||v===null)return v;if(d>3||typeof v!='object')return 0;if(Array.isArray(v))return v.slice(0,3000).map(x=>cleanVal(x,d+1));const o={};for(const k of Object.keys(v).slice(0,60))if(/^[a-z0-9_]{1,12}$/i.test(k))o[k]=cleanVal(v[k],d+1);return o}
const solo=new Map(); // кто сейчас в соло-играх: сессия -> {game,at}
const online=id=>{let n=[...rooms.values()].filter(r=>r.game==id).reduce((a,r)=>a+r.players.size,0);for(const[k,v]of solo){if(Date.now()-v.at>70000)solo.delete(k);else if(v.game==id)n++}return n};
const thumb=l=>l.p.filter(p=>p.sx<=120&&p.sz<=120).slice(0,250).map(p=>[p.x,p.z,p.sx,p.sz,p.c,p.y]);
const info=g=>({id:g.id,title:g.title,desc:g.desc,author:g.author,mode:g.mode,max:g.max,plays:g.plays||0,updated:g.updated,builtin:!!g.builtin,online:online(g.id),thumb:thumb(g.level)});

function send(res,code,body,type='application/json; charset=utf-8',req){const h={'content-type':type,'cache-control':'no-cache'};let b=typeof body=='string'||Buffer.isBuffer(body)?body:JSON.stringify(body);
if(req&&/gzip/.test(req.headers['accept-encoding']||'')){b=zlib.gzipSync(b);h['content-encoding']='gzip'}res.writeHead(code,h);res.end(b)}
const readBody=req=>new Promise((ok,no)=>{let n=0;const a=[];req.on('data',c=>{n+=c.length;if(n>1.5e6){no(new Error('big'));req.destroy()}else a.push(c)});req.on('end',()=>{try{ok(JSON.parse(Buffer.concat(a).toString()||'{}'))}catch(e){no(e)}});req.on('error',no)});
const MIME={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css','.json':'application/json','.png':'image/png','.svg':'image/svg+xml'};

const server=http.createServer(async(req,res)=>{try{
const u=new URL(req.url,'http://x'),m=u.pathname.match(/^\/api\/games(?:\/([\w-]+))?$/);
if(m){const id=m[1],g=id&&games.get(id);
 if(req.method=='GET'){if(!id)return send(res,200,[...games.values()].map(info),undefined,req);if(!g)return send(res,404,{error:'Игра не найдена'});
  if(u.searchParams.has('play'))g.plays=(g.plays||0)+1;const{key,...pub}=g;return send(res,200,{...pub,mine:!!key&&key===req.headers['x-key']},undefined,req)}
 if(req.method=='DELETE'){if(!g||g.builtin||g.key!==req.headers['x-key'])return send(res,403,{error:'Нет доступа'});games.delete(id);fs.rmSync(path.join(DATA,id+'.json'),{force:true});ghSave(id,null);return send(res,200,{ok:1})}
 if(req.method=='POST'){const b=await readBody(req),key=String(req.headers['x-key']||'');
  if(key.length<16)return send(res,400,{error:'Нет ключа автора'});
  if(!b.level||!Array.isArray(b.level.p)||!b.level.p.length||b.level.p.length>2000)return send(res,400,{error:'Уровень пустой или больше 2000 объектов'});
  if(g&&(g.builtin||g.key!==key))return send(res,403,{error:'Это не твоя игра'});
  if(!g&&games.size>500)return send(res,429,{error:'Слишком много игр на сервере'});
  const level={p:cleanVal(b.level.p).filter(p=>p&&typeof p.t=='string'&&['x','y','z','sx','sy','sz'].every(k=>typeof p[k]=='number')),s:Object.fromEntries(Object.entries(cleanVal(b.level.s||{})).filter(([k,v])=>typeof v!='string'&&typeof v!='object'))};
  for(const p of level.p){p.ry=+p.ry||0;if(!/^#[0-9a-f]{6}$/i.test(p.c))p.c='#999999';p.n=String(p.n||'');p.tr=+p.tr||0}
  const n={id:g?g.id:crypto.randomBytes(5).toString('hex'),key,title:clean(b.title,40)||'Без названия',desc:clean(b.desc,300),author:clean(b.author,20)||'Игрок',mode:b.mode=='solo'?'solo':'multi',max:Math.min(20,Math.max(2,b.max|0||8)),plays:g?g.plays:0,updated:Date.now(),level};
  games.set(n.id,n);fs.writeFileSync(path.join(DATA,n.id+'.json'),JSON.stringify(n));ghSave(n.id,n);return send(res,200,{id:n.id})}
 return send(res,405,{error:'method'})}
if(u.pathname=='/api/ping'&&req.method=='POST'){const s=String(u.searchParams.get('s')).slice(0,40),g=games.get(u.searchParams.get('g'));if(u.searchParams.has('bye'))solo.delete(s);else if(g&&g.mode=='solo'&&(solo.has(s)||solo.size<5000))solo.set(s,{game:g.id,at:Date.now()});return send(res,200,{ok:1})}
if(u.pathname=='/health')return send(res,200,{ok:1});
const f=path.join(PUB,path.normalize(u.pathname=='/'?'index.html':decodeURIComponent(u.pathname)));
if(!f.startsWith(PUB+path.sep)||!fs.existsSync(f)||!fs.statSync(f).isFile())return send(res,404,'Not found','text/plain');
send(res,200,fs.readFileSync(f),MIME[path.extname(f)]||'application/octet-stream',req)
}catch(e){if(!res.headersSent)send(res,400,{error:'Ошибка запроса'})}});

/* ---------- WebSocket ---------- */
function frame(op,data){const n=data.length;let h;if(n<126)h=Buffer.from([128|op,n]);else if(n<65536){h=Buffer.alloc(4);h[0]=128|op;h[1]=126;h.writeUInt16BE(n,2)}else{h=Buffer.alloc(10);h[0]=128|op;h[1]=127;h.writeBigUInt64BE(BigInt(n),2)}return Buffer.concat([h,data])}
function wsWrap(sock,onMsg,onClose){let buf=Buffer.alloc(0),parts=[],total=0,dead=false;
 const c={alive:true,send(o){if(!dead&&sock.writableLength<4e6)sock.write(frame(1,Buffer.from(JSON.stringify(o))))},ping(){if(!dead)sock.write(frame(9,Buffer.alloc(0)))},close(){if(dead)return;dead=true;sock.destroy();onClose()}};
 sock.on('data',d=>{buf=Buffer.concat([buf,d]);while(!dead&&buf.length>=2){const fin=buf[0]&128,op=buf[0]&15,masked=buf[1]&128;let n=buf[1]&127,o=2;
  if(n==126){if(buf.length<4)return;n=buf.readUInt16BE(2);o=4}else if(n==127){if(buf.length<10)return;n=Number(buf.readBigUInt64BE(2));o=10}
  if(!masked||n>1e6)return c.close();if(buf.length<o+4+n)return;const k=buf.subarray(o,o+4),p=Buffer.from(buf.subarray(o+4,o+4+n));for(let i=0;i<n;i++)p[i]^=k[i&3];buf=buf.subarray(o+4+n);
  c.alive=true;if(op==8)return c.close();if(op==9){sock.write(frame(10,p));continue}if(op==10)continue;
  parts.push(p);total+=n;if(total>1e6)return c.close();if(fin){const s=Buffer.concat(parts).toString();parts=[];total=0;try{onMsg(JSON.parse(s))}catch(e){}}}});
 sock.on('close',()=>c.close());sock.on('error',()=>c.close());return c}
const conns=new Set();let nextId=1;
server.on('upgrade',(req,sock)=>{const k=req.headers['sec-websocket-key'];if(!req.url.startsWith('/ws')||!k)return sock.destroy();
 sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+crypto.createHash('sha1').update(k+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')+'\r\n\r\n');sock.setNoDelay(true);
 const id=nextId++;let room=null,me=null;
 const others=o=>{for(const p of room.players.values())if(p.id!==id)p.c.send(o)};
 const c=wsWrap(sock,m=>{if(!m||typeof m!='object')return;
  if(m.t=='join'&&!room){const g=games.get(String(m.game));if(!g||g.mode!='multi')return c.send({t:'err',error:'Игра недоступна'});
   room=[...rooms.values()].find(r=>r.game==g.id&&r.v==g.updated&&r.players.size<g.max);
   if(!room){room={key:crypto.randomUUID(),game:g.id,v:g.updated,host:id,players:new Map()};rooms.set(room.key,room)}
   me={id,c,name:clean(m.name,20)||'Игрок'+id,skin:cleanVal(m.skin||{})};
   c.send({t:'welcome',id,host:room.host,players:[...room.players.values()].map(p=>({id:p.id,name:p.name,skin:p.skin}))});
   room.players.set(id,me);others({t:'join',id,name:me.name,skin:me.skin});return}
  if(!room)return;
  if(m.t=='p')others({t:'p',id,s:m.s});
  else if((m.t=='w'||m.t=='ge')&&room.host==id){if(m.to){const p=room.players.get(m.to);if(p)p.c.send(m)}else others(m)}
  else if(m.t=='ev'){const h=room.players.get(room.host);if(h&&h.id!=id)h.c.send({t:'ev',id,e:m.e})}
  else if(m.t=='chat')others({t:'chat',id,name:me.name,text:clean(m.text,120)});
  else if(m.t=='away'&&room.host==id){const n=[...room.players.keys()].find(x=>x!=id);if(n){room.host=n;for(const p of room.players.values())p.c.send({t:'host',id:n})}}
 },()=>{conns.delete(c);if(!room)return;room.players.delete(id);if(!room.players.size){rooms.delete(room.key);return}others({t:'leave',id});if(room.host==id){room.host=room.players.keys().next().value;others({t:'host',id:room.host})}});
 conns.add(c)});
setInterval(()=>{for(const c of conns){if(!c.alive){c.close();continue}c.alive=false;c.ping()}},25000);

loadDir(DATA,false);
ghLoad().finally(()=>server.listen(PORT,()=>console.log('BOBLOX http://localhost:'+PORT)));
