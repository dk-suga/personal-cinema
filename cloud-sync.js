import {initializeApp} from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-app.js';
import {getAuth,onAuthStateChanged,signInWithEmailAndPassword,signOut,setPersistence,browserLocalPersistence,indexedDBLocalPersistence} from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-auth.js';
import {getFirestore,collection,doc,getDoc,onSnapshot,runTransaction,serverTimestamp} from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js';
import {firebaseConfig,ownerUid} from './firebase-config.js';
import {canonical,SyncModel,overlaySignature} from './sync-model.mjs?v=20261208a';
const bridge=window.cinemaBridge,store=window.cinemaStorage,gate=document.getElementById('cloud-gate'),error=document.getElementById('cloud-error'),login=document.getElementById('cloud-login');
const sdk=initializeApp(firebaseConfig),auth=getAuth(sdk),firestore=getFirestore(sdk),journalKey='cloud:'+firebaseConfig.projectId+':'+ownerUid;
let model,device,user,stops=[],ready=false,initialized=false,initializing=false,flushing=false,writingKey=null,generation=0,processing=Promise.resolve(),uploadConsent=false;
const editingRevisions=new Map();bridge.recordRevision=id=>model?.remote.get('records/'+id)?.rev||0;bridge.recordSaving=(id,rev)=>{if(id)editingRevisions.set('records/'+id,rev)};
let projectedSignature=null,projectedDocs=new Map();
const remoteParts=new Map(),imageMemory=new Map(),imagePromises=new Map(),hashCache=new Map();
const bar=document.createElement('div');bar.className='cloud-status';bar.innerHTML='<span>Подключаем облако…</span><button type="button" id="cloud-retry">Повторить</button><button type="button" id="cloud-review" hidden>Разобрать изменения</button><button type="button" id="cloud-signout">Выйти</button>';const cloudDetails=document.createElement('details');cloudDetails.className='cloud-details';cloudDetails.innerHTML='<summary>Облако</summary>';cloudDetails.append(bar);document.querySelector('footer').append(cloudDetails);
const status=(text,state='ok')=>{bar.querySelector('span').textContent=text;bar.dataset.state=state;document.getElementById('cloud-review').hidden=!model?.conflicts.size;document.getElementById('cloud-retry').hidden=state!=='error';if(state==='error')cloudDetails.open=true};
const locked=value=>{document.documentElement.classList.toggle('cloud-locked',value);gate.hidden=!value;if(!value){login.elements.password.value='';clearTimeout(loadingTimer)}};
const showError=err=>{const code=String(err?.code||'');if(code.includes('permission-denied'))return 'Нет доступа к базе. Проверь опубликованные правила Firestore и UID.';if(code.includes('unauthorized-domain'))return 'Добавь dk-suga.github.io в Authorized domains Firebase Authentication.';if(code.includes('network'))return 'Нет связи с Firebase. Проверь подключение к интернету.';if(code.includes('invalid-credential')||code.includes('wrong-password')||code.includes('user-not-found')||code.includes('invalid-email'))return 'Не удалось войти. Проверь email и пароль.';if(code.includes('too-many-requests'))return 'Слишком много попыток. Попробуй войти позже.';return err?.message==='large-image'?'Постер слишком большой для синхронизации. Загрузи его заново через редактор карточки.':'Синхронизация приостановлена. Данные устройства сохранены; повтори подключение.'};
const journal=()=>store.put(journalKey,model.journal()).catch(()=>status('Не удалось сохранить очередь изменений на устройстве','error'));
const enqueue=task=>{processing=processing.then(task).catch(err=>{status(showError(err),'error');if(user&&document.documentElement.classList.contains('cloud-locked'))connectionError(err)});return processing};
function refreshStatus(){if(model.conflicts.size)return status('Нужно выбрать версию изменений','error');if(!navigator.onLine)return status('Без интернета · изменения сохраняются на устройстве','pending');if(model.pending.size)return status('Сохраняем изменения','pending');status(ready?'Всё сохранено в облаке':'Подключаем облако…',ready?'ok':'pending')}
async function hashImage(value){if(hashCache.has(value))return hashCache.get(value);const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value)),hash=Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,'0')).join('');hashCache.set(value,hash);imageMemory.set(hash,value);await store.put('image:'+hash,value);return hash}
async function imageRef(owner,key,refKey){const value=owner[key];if(typeof value==='string'&&value.startsWith('data:image/')){if(new TextEncoder().encode(value).length>700000)throw Error('large-image');const hash=await hashImage(value);owner[refKey]=hash;delete owner[key]}else if(value){throw Error('unpacked-image')}}
async function packRecord(value){const r=structuredClone(value);await imageRef(r,'image','imageRef');for(const v of r.sessions||[])await imageRef(v,'poster','posterRef');return r}
async function stateDocs(state){const docs=new Map();for(const r of state.records)docs.set('records/'+r.id,canonical(await packRecord(r)));for(const c of state.collections||[])docs.set('collections/'+c.id,canonical(c));const meta=structuredClone(state);delete meta.records;delete meta.collections;meta.importDrafts=await Promise.all((meta.importDrafts||[]).map(packRecord));docs.set('settings/metadata',canonical(meta));return docs}
async function loadImage(hash){if(imageMemory.has(hash))return imageMemory.get(hash);if(imagePromises.has(hash))return imagePromises.get(hash);const promise=(async()=>{const cached=await store.get('image:'+hash).catch(()=>null);if(cached){imageMemory.set(hash,cached);return cached}const snap=await getDoc(doc(firestore,'cinemaUsers',ownerUid,'images',hash));if(!snap.exists())throw Error('missing-image');const data=snap.data().dataUrl;if(typeof data!=='string'||!data.startsWith('data:image/'))throw Error('invalid-image');imageMemory.set(hash,data);await store.put('image:'+hash,data);return data})();imagePromises.set(hash,promise);try{return await promise}finally{imagePromises.delete(hash)}}
async function hydrate(r){if(r.imageRef){r.image=await loadImage(r.imageRef);delete r.imageRef}r.image=r.image||'';for(const v of r.sessions||[])if(v.posterRef){v.poster=await loadImage(v.posterRef);delete v.posterRef}return r}
async function docsState(docs){let state={records:[],collections:[],halls:[],goals:{},sessionSchema:1,curatedCollectionsV1:true,importCleanupV2:true,archiveCollectionsV3:true,importDrafts:[],collectionTrash:[]};const meta=docs.get('settings/metadata');if(meta)Object.assign(state,JSON.parse(meta));state.records=await Promise.all([...docs].filter(([k])=>k.startsWith('records/')).map(([,v])=>hydrate(JSON.parse(v))));state.collections=[...docs].filter(([k])=>k.startsWith('collections/')).map(([,v])=>JSON.parse(v));state.importDrafts=await Promise.all((state.importDrafts||[]).map(hydrate));return state}
async function ensureImages(json){if(json===null)return;const object=JSON.parse(json),refs=new Set();const visit=v=>{if(!v||typeof v!=='object')return;for(const [key,value]of Object.entries(v)){if((key==='imageRef'||key==='posterRef')&&typeof value==='string')refs.add(value);else if(typeof value==='object')visit(value)}};visit(object);for(const hash of refs){const key='uploaded:'+firebaseConfig.projectId+':'+hash;if(await store.get(key))continue;const value=imageMemory.get(hash);if(!value)continue;await runTransaction(firestore,async tx=>{const ref=doc(firestore,'cinemaUsers',ownerUid,'images',hash),snap=await tx.get(ref);if(!snap.exists())tx.set(ref,{dataUrl:value})});await store.put(key,true);await store.put('image:'+hash,value)}}
async function applyOverlay(){
 const docs=model.overlay(),signature=overlaySignature(docs);
 if(signature===projectedSignature){refreshStatus();return}
 const before=generation,state=await docsState(docs);
 if(before!==generation){enqueue(applyOverlay);return}
 projectedSignature=signature;projectedDocs=new Map(docs);
 bridge.applyState(state);
 // applyState repairs legacy sessions while suppressing ordinary user-change events.
 // Queue those repairs explicitly, or every cloud load restores the old duplicates.
 const repaired=await stateDocs(bridge.getState());
 if(before!==generation){enqueue(applyOverlay);return}
 if(overlaySignature(repaired)!==signature){
  model.captureChanges(docs,repaired);
  projectedDocs=new Map(repaired);
  projectedSignature=overlaySignature(model.overlay());
  await journal();
 }
 refreshStatus();
}
async function flush(){if(flushing||!ready||!user||!navigator.onLine)return;flushing=true;let retry=true;try{for(const [key,p]of [...model.pending]){if(!user||!navigator.onLine)break;if(model.conflicts.has(key))continue;const sent={...p};writingKey=key;await ensureImages(sent.json);const result=await runTransaction(firestore,async tx=>{const ref=doc(firestore,'cinemaUsers',ownerUid,...key.split('/')),snap=await tx.get(ref),r=snap.exists()?snap.data():{rev:0};if((r.rev||0)!==sent.baseRev){if((r.deleted?null:r.json)===sent.json)return {...r};const err=Error('conflict');err.remote=r;throw err}const next={rev:sent.baseRev+1,json:sent.json||'',deleted:sent.json===null,writer:device};if(new TextEncoder().encode(next.json).length>800000)throw Error('large-image');tx.set(ref,{...next,updatedAt:serverTimestamp()});return next});model.acknowledge(key,sent,result);await journal();refreshStatus()}}catch(err){retry=false;if(err.message==='conflict'&&writingKey){model.receive(new Map([[writingKey,err.remote]]));await journal();refreshStatus()}else status(showError(err),'error')}finally{writingKey=null;flushing=false}if(retry&&model.pending.size&&!model.conflicts.size&&navigator.onLine&&ready)setTimeout(()=>flush(),1500)}
bridge.onChange=state=>{if(!ready||!initialized||initializing)return;generation++;const copy=structuredClone(state);enqueue(async()=>{if(!model)return;const docs=await stateDocs(copy);model.captureChanges(projectedDocs,docs);projectedDocs=new Map(docs);projectedSignature=overlaySignature(model.overlay());for(const [key,rev]of editingRevisions){const p=model.pending.get(key);if(p){p.baseRev=Math.min(p.baseRev,rev);if((model.remote.get(key)?.rev||0)>p.baseRev)model.conflicts.add(key)}editingRevisions.delete(key)}await journal();refreshStatus();flush()})};
function combinedRemote(){const all=new Map();for(const part of remoteParts.values())for(const [key,value]of part.docs)all.set(key,value);return all}
function backupButton(copy){if(document.getElementById('before-cloud-backup'))return;const button=document.createElement('button');button.id='before-cloud-backup';button.className='btn small';button.textContent='Копия до подключения';button.onclick=()=>bridge.downloadState(copy,'personal-cinema-before-cloud.json');document.querySelector('footer').append(button)}
function initialChoice(remote,local){return new Promise(resolve=>{bridge.openDecision('На устройстве и в облаке есть записи',`<p>Выбери, какую коллекцию открыть. Текущая копия устройства сохранена отдельно.</p><div class="cloud-decisions"><button class="btn primary" id="choose-cloud">Открыть облачную коллекцию</button><button class="btn" id="choose-merge">Объединить коллекции</button><button class="btn" id="download-before-cloud">Скачать копию устройства</button></div>`);document.getElementById('choose-cloud').onclick=()=>{bridge.closeDecision();resolve('cloud')};document.getElementById('choose-merge').onclick=()=>{bridge.closeDecision();resolve('merge')};document.getElementById('download-before-cloud').onclick=()=>bridge.downloadState(local,'personal-cinema-before-cloud.json')})}
async function receiveAll(){if(!user||remoteParts.size!==3||![...remoteParts.values()].every(v=>v.server))return;ready=true;const remote=combinedRemote();if(!initialized&&!initializing){initializing=true;const local=bridge.getState();if(!model.remote.size&&!model.pending.size){const localDocs=await stateDocs(local),hasCloud=remote.size>0;if(hasCloud&&local.records.length){locked(false);await store.put('before-cloud:'+ownerUid,local);backupButton(local);const choice=await initialChoice(remote,local);model.receive(remote);if(choice==='merge'){const merged=new Map([...model.overlay(),...localDocs]);model.capture(merged);for(const [key,r]of remote){const localJson=localDocs.get(key);if(localJson!==undefined&&localJson!==(r.deleted?null:r.json))model.conflicts.add(key)}}}else{model.receive(remote);if(!hasCloud){uploadConsent=true;model.capture(localDocs)}}}else model.receive(remote);initialized=true;initializing=false}else if(initialized)model.receive(remote);else return;await journal();await applyOverlay();locked(false);flush()}
function conflicts(){const keys=[...model.conflicts];if(!keys.length)return;const key=keys[0],pending=model.pending.get(key);let title=key;try{title=JSON.parse(pending?.json||model.remote.get(key)?.json||'{}').title||JSON.parse(pending?.json||'{}').name||'Настройки и подборки'}catch{}bridge.openDecision('Изменения на двух устройствах',`<p><b>${bridge.escape(title)}</b></p><p>Обе версии сохранены. Какую оставить?</p><div class="cloud-decisions"><button class="btn primary" id="conflict-local">Версию этого устройства</button><button class="btn" id="conflict-cloud">Версию из облака</button><button class="btn" id="conflict-backup">Скачать обе версии</button></div>`);const resolve=useLocal=>enqueue(async()=>{model.resolve(key,useLocal);await journal();await applyOverlay();bridge.closeDecision();refreshStatus();flush();if(model.conflicts.size)conflicts()});document.getElementById('conflict-local').onclick=()=>resolve(true);document.getElementById('conflict-cloud').onclick=()=>resolve(false);document.getElementById('conflict-backup').onclick=()=>bridge.downloadState({key,local:pending?.json,cloud:model.remote.get(key)},'personal-cinema-conflict.json')}
const gateMessage=document.getElementById('cloud-progress'),gateRetry=document.getElementById('cloud-connect-retry');
let authObserved=false,signingIn=false,sessionEpoch=0,lockOwned=false,lockRequest=null,loadingTimer=0;
function gateState(mode,message=''){
 login.hidden=mode!=='login';
 login.querySelector('button').disabled=!authObserved||signingIn;
 gateMessage.textContent=message;
 gateRetry.hidden=!['loading','error','waiting'].includes(mode);
 gateRetry.disabled=mode==='loading';
}
function connectionError(err){clearTimeout(loadingTimer);error.textContent=showError(err);if(!user){gateState('login');return}gateState('error','Вход выполнен. Не удалось загрузить коллекцию. Повтори подключение — пароль вводить заново не нужно.')}
async function acquireSyncLock(){
 if(lockOwned||!navigator.locks)return true;
 if(lockRequest)return lockRequest;
 lockRequest=new Promise(resolve=>{
  navigator.locks.request('personal-cinema-sync:'+firebaseConfig.projectId,{ifAvailable:true},lock=>{
   if(!lock){resolve(false);return}
   lockOwned=true;resolve(true);return new Promise(()=>{});
  }).catch(()=>resolve(false));
 });
 const acquired=await lockRequest;lockRequest=null;return acquired;
}
async function startSession(current){
 const epoch=++sessionEpoch;
 for(const stop of stops)stop();stops=[];remoteParts.clear();ready=false;initialized=false;initializing=false;projectedSignature=null;
 locked(true);user=current;
 if(!current){clearTimeout(loadingTimer);model=null;gateState('login');return}
 if(current.uid!==ownerUid){await signOut(auth);error.textContent='Этот аккаунт не имеет доступа к коллекции.';return}
 error.textContent='';gateState('loading','Вход выполнен. Загружаем коллекцию…');
 clearTimeout(loadingTimer);loadingTimer=setTimeout(()=>{if(epoch===sessionEpoch&&!ready)gateState('error','Вход выполнен. Загрузка занимает больше обычного. Можно повторить подключение без ввода пароля.')},20000);
 if(!await acquireSyncLock()){
  if(epoch!==sessionEpoch)return;
  clearTimeout(loadingTimer);gateState('waiting','Вход выполнен. Коллекция открыта в другой вкладке или в приложении с экрана Домой. Закрой её и нажми «Повторить подключение».');return;
 }
 if(epoch!==sessionEpoch)return;
 await processing;
 const saved=await store.get(journalKey);
 if(epoch!==sessionEpoch)return;
 if(!model)model=new SyncModel(device,saved||{});
 await stateDocs(bridge.getState());
 if(epoch!==sessionEpoch)return;
 refreshStatus();
 for(const kind of ['records','collections','settings']){
  const ref=collection(firestore,'cinemaUsers',ownerUid,kind);
  stops.push(onSnapshot(ref,{includeMetadataChanges:true},snapshot=>{
   if(epoch!==sessionEpoch)return;
   const docs=new Map(snapshot.docs.map(d=>[kind+'/'+d.id,d.data()]));remoteParts.set(kind,{docs,server:!snapshot.metadata.fromCache});
   enqueue(async()=>{if(epoch===sessionEpoch)await receiveAll()});
  },err=>{if(epoch===sessionEpoch){status(showError(err),'error');connectionError(err)}}));
 }
}
async function useDurableAuth(){
 // Only explicit sign-in changes persistence. Restore existing sessions as configured by Firebase.
 try{await setPersistence(auth,indexedDBLocalPersistence)}catch{await setPersistence(auth,browserLocalPersistence)}
}
login.onsubmit=async event=>{
 event.preventDefault();if(!authObserved||signingIn)return;
 if(auth.currentUser){startSession(auth.currentUser).catch(connectionError);return}
 signingIn=true;error.textContent='';gateState('login','Проверяем данные…');
 try{
  const fd=new FormData(login),email=String(fd.get('email')).trim(),password=String(fd.get('password'));
  await useDurableAuth();
  await signInWithEmailAndPassword(auth,email,password);
  // The observer owns navigation. Clear credentials only once the collection opens.
 }catch(err){error.textContent=showError(err);gateState('login')}
 finally{signingIn=false;login.querySelector('button').disabled=!authObserved;}
};
async function retryConnection(){
 error.textContent='';
 if(auth.currentUser)try{await startSession(auth.currentUser)}catch(err){connectionError(err)}
 else gateState('login');
}
gateRetry.onclick=retryConnection;
document.getElementById('cloud-review').onclick=conflicts;
document.getElementById('cloud-retry').onclick=retryConnection;
document.getElementById('cloud-signout').onclick=async()=>{await processing;if(model)await journal();await signOut(auth)};
window.addEventListener('online',()=>{if(user&&model){refreshStatus();flush()}if(user&&!ready)retryConnection()});
window.addEventListener('offline',()=>{if(model)refreshStatus()});
gateState('loading','Проверяем сохранённый вход…');
try{
 await bridge.ready;
 const previousCopy=await store.get('before-cloud:'+ownerUid);if(previousCopy)backupButton(previousCopy);
 device=await store.get('device-id');if(!device){device=crypto.randomUUID();await store.put('device-id',device)}
 device+=':'+crypto.randomUUID();
 onAuthStateChanged(auth,current=>{authObserved=true;startSession(current).catch(connectionError)},connectionError);
 window.cinemaCloudLoaded=true;
}catch(err){authObserved=false;gateState('error','Не удалось открыть хранилище устройства. Обнови страницу и проверь, разрешено ли сохранение данных для сайта.');error.textContent=showError(err);gateRetry.onclick=()=>location.reload();}
