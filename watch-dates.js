/* Date arithmetic uses calendar days in UTC; no daylight-saving/time-zone drift. */
function watchDateNumber(value){
 if(!/^\d{4}-\d{2}-\d{2}$/.test(value||''))throw Error('Выбери корректную дату');
 const n=Date.parse(value+'T00:00:00Z');
 if(!Number.isFinite(n)||new Date(n).toISOString().slice(0,10)!==value)throw Error('Выбери корректную дату');
 return n/86400000;
}
function shiftWatchDate(value,delta){if(!value)return '';const result=new Date((watchDateNumber(value)+delta)*86400000).toISOString().slice(0,10);watchDateNumber(result);return result}
function changeWatchDates(record,sessionId,change,today){
 const copy=structuredClone(record),view=copy.sessions?.find(v=>v.id===sessionId);
 if(!view)throw Error('Просмотр больше не найден. Открой карточку заново');
 const original=structuredClone(view),days=Array.isArray(view.days)?view.days:[];
 if(change.mode==='shift'){
  const anchor=view.start||view.period?.start||[...days].sort()[0]||view.end;
  if(!anchor)throw Error('У просмотра пока нет дат. Выбери «Изменить начало и завершение»');
  const delta=watchDateNumber(change.to)-watchDateNumber(anchor);
  view.start=shiftWatchDate(view.start,delta);view.end=shiftWatchDate(view.end,delta);
  view.days=days.map(d=>shiftWatchDate(d,delta));
  if(view.period)view.period={...view.period,start:shiftWatchDate(view.period.start,delta),end:shiftWatchDate(view.period.end,delta)};
 }else if(change.mode==='day'){
  const from=change.from,to=change.to;watchDateNumber(from);watchDateNumber(to);
  if(!episodic(copy)){
   if((view.end||view.start)!==from)throw Error('Дата уже изменилась. Открой просмотр заново');
   view.start=to;view.end=view.status==='Done'?to:'';view.days=days.map(d=>d===from?to:d);
  }else{
   if(view.period||(!days.length&&view.start&&view.end&&view.start!==view.end))throw Error('У этого просмотра задан сплошной период. Сдвинь его целиком или измени границы');
   if(!days.includes(from)&&view.start!==from&&view.end!==from)throw Error('Этот день не отмечен у выбранного просмотра');
   if(to!==from&&days.includes(to))throw Error('Этот день уже отмечен. Выбери другую дату');
   view.days=days.map(d=>d===from?to:d);
   const points=[...view.days,view.start===from?to:view.start,view.end===from?to:view.end].filter(Boolean).sort();
   view.start=points[0]||'';view.end=view.status==='Done'?(points.at(-1)||''):'';
  }
 }else if(change.mode==='bounds'){
  view.start=change.start||'';view.end=change.end||'';
  if(!episodic(copy)){const d=view.end||view.start;view.start=d;view.end=view.status==='Done'?d:'';view.days=d?[d]:[]}
  else{
   if(days.some(d=>view.start&&d<view.start||view.end&&d>view.end))throw Error('Отмеченные дни выходят за новые границы. Для переноса всех дат выбери «Сдвинуть весь период»');
   if(view.period)view.period={...view.period,start:view.start,end:view.end||view.start};
  }
 }else throw Error('Выбери способ изменения дат');
 view.days=[...new Set(view.days||[])].sort();
 const all=[view.start,view.end,...view.days,view.period?.start,view.period?.end].filter(Boolean);
 if(!all.length)throw Error('Укажи дату просмотра');
 for(const d of all){watchDateNumber(d);if(d>today)throw Error('Дату фактического просмотра нельзя перенести в будущее')}
 if(view.start&&view.end&&view.start>view.end)throw Error('Дата завершения раньше начала');
 if(view.status==='Done'&&!view.end)throw Error('У завершённого просмотра должна быть дата завершения');
 if(copy.sessions.some(v=>v.id!==sessionId&&v.status==='Done'&&view.status==='Done'&&v.end===view.end&&(!episodic(copy)||v.kind===view.kind&&v.start===view.start)))throw Error('Такой просмотр уже записан на эту дату');
 // Keep the existing history order; the last session remains the current one.
 const last=copy.sessions.at(-1);
 if(last){copy.status=last.status;copy.start=last.start;copy.end=last.end;copy.watchDays=last.days;copy.archivePeriod=last.period;copy.rewatch=last.kind==='rewatch'}
 return {record:copy,view,original};
}
function watchDateEditor(recordId,sessionId,fromDay='',suggestedDay=''){
 const record=db.records.find(r=>r.id===recordId),view=record?.sessions?.find(v=>v.id===sessionId);
 if(!view){toast('Просмотр не найден');return}
 const signature=JSON.stringify(record.sessions),revision=window.cinemaBridge.recordRevision?.(recordId)||0;
 const anchor=view.start||view.period?.start||[...(view.days||[])].sort()[0]||view.end||'';
 const individual=!view.period&&((view.days||[]).length>0||view.start===view.end||!episodic(record));
 const options=[['shift','Сдвинуть весь период'],['bounds','Изменить начало и завершение'],...(individual?[['day','Перенести один день']]:[])];
 const initial=suggestedDay?'shift':fromDay&&individual?'day':'shift';
 const marked=[...new Set([...(view.days||[]),view.start,view.end].filter(Boolean))].sort();
 openModal(`<h2>${E(record.title)}</h2><p class="hint">Изменяется только выбранный просмотр. При сдвиге сохраняются длительность и интервалы между отмеченными днями.</p><form id="watch-date-form"><div class="formgrid"><label class="full">Что изменить<select name="mode">${options.map(([v,t])=>`<option value="${v}" ${v===initial?'selected':''}>${t}</option>`).join('')}</select></label><label class="full" data-date-part="shift">Новое начало периода<input type="date" name="shiftTo" max="${dayKey()}" value="${E(suggestedDay?shiftWatchDate(anchor,watchDateNumber(suggestedDay)-watchDateNumber(fromDay||anchor)):anchor)}"></label><label data-date-part="bounds">Начало<input type="date" name="start" max="${dayKey()}" value="${E(view.start)}"></label><label data-date-part="bounds">Завершение<input type="date" name="end" max="${dayKey()}" value="${E(view.end)}"></label><label data-date-part="day">Какой день<select name="from">${marked.map(d=>`<option value="${d}" ${d===fromDay?'selected':''}>${date(d)}</option>`).join('')}</select></label><label data-date-part="day">Новая дата<input type="date" name="dayTo" max="${dayKey()}" value="${E(suggestedDay||fromDay||marked[0]||'')}"></label></div><p id="watch-date-preview" class="date-preview" role="status"></p><p id="watch-date-error" class="date-error" role="alert"></p><div class="form-actions"><button type="button" class="btn" id="cancel-watch-dates">Назад</button><button type="submit" class="btn primary">Сохранить даты</button></div></form>`,'Изменить даты просмотра');
 const form=$('#watch-date-form'),err=$('#watch-date-error'),preview=$('#watch-date-preview');
 function change(){const f=new FormData(form),mode=String(f.get('mode'));return {mode,to:String(f.get(mode==='day'?'dayTo':'shiftTo')),from:String(f.get('from')),start:String(f.get('start')),end:String(f.get('end'))}}
 function update(){const c=change();form.querySelectorAll('[data-date-part]').forEach(el=>{el.hidden=el.dataset.datePart!==c.mode;el.querySelectorAll('input,select').forEach(input=>input.disabled=el.hidden)});err.textContent='';try{const {view:v}=changeWatchDates(record,sessionId,change(),dayKey());preview.textContent=(v.start?date(v.start):'—')+(v.end&&v.end!==v.start?' — '+date(v.end):'')+` · Отмеченных дней: ${v.days.length}`;form.querySelector('[type="submit"]').disabled=false}catch(e){err.textContent=e.message;preview.textContent='';form.querySelector('[type="submit"]').disabled=true}}
 form.oninput=update;form.onchange=update;
 $('#cancel-watch-dates').onclick=()=>openCard(recordId);
 form.onsubmit=e=>{e.preventDefault();try{
  const current=db.records.find(r=>r.id===recordId);
  if(!current||JSON.stringify(current.sessions)!==signature)throw Error('История изменилась на другом устройстве. Открой просмотр заново');
  const result=changeWatchDates(current,sessionId,change(),dayKey());
  window.cinemaBridge.recordSaving?.(recordId,revision);
  db.records=db.records.map(r=>r.id===recordId?result.record:r);save();
  const focus=result.view.end||result.view.start||result.view.days[0];
  year=focus.slice(0,4);calYear=Number(year);month=Number(focus.slice(5,7))-1;day=focus;tab='calendar';$('#modal').close();render();toast('Даты просмотра изменены');
 }catch(e){err.textContent=e.message}};
 update();
}
(function(){
 const originalCard=openCard;
 openCard=function(id){originalCard(id);const r=db.records.find(r=>r.id===id);if(!r)return;const views=[...viewsOf(r)].reverse();$('#modalbody').querySelectorAll('.history-row').forEach((row,i)=>{const v=views[i];if(!v)return;const button=document.createElement('button');button.type='button';button.className='btn small history-actions';button.textContent='Изменить даты';button.onclick=()=>watchDateEditor(id,v.id);row.lastElementChild.append(button)})};
 const originalCalendar=calendar;
 calendar=function(){originalCalendar();
  if(day){const items=dailyRecords(day);if(items.length){const box=document.createElement('div');box.className='date-actions';for(const r of items)for(const v of viewsOf(r).filter(v=>sessionWatchedOn(r,v,day))){const b=document.createElement('button');b.className='btn small';b.textContent='Перенести: '+r.title;b.onclick=()=>watchDateEditor(r.id,v.id,day);box.append(b)}$('#inner .calendar-legend')?.before(box)}}
  document.querySelectorAll('[data-common-day]').forEach(cell=>{
   const key=cell.dataset.commonDay,records=dailyRecords(key);
   cell.querySelectorAll('.calendar-story').forEach((label,i)=>{const r=records[i],v=r&&viewsOf(r).find(v=>sessionWatchedOn(r,v,key));if(!v)return;label.draggable=true;label.title='Перетащи на другую дату, чтобы сдвинуть просмотр';label.ondragstart=e=>{e.dataTransfer.setData('application/x-cinema-watch',JSON.stringify({record:r.id,session:v.id,from:key}));e.dataTransfer.effectAllowed='move'};});
   cell.ondragover=e=>{if([...e.dataTransfer.types].includes('application/x-cinema-watch')){e.preventDefault();cell.classList.add('drop-target')}};
   cell.ondragleave=()=>cell.classList.remove('drop-target');
   cell.ondrop=e=>{e.preventDefault();cell.classList.remove('drop-target');try{const data=JSON.parse(e.dataTransfer.getData('application/x-cinema-watch'));if(data.from!==key)watchDateEditor(data.record,data.session,data.from,key)}catch{toast('Не удалось перенести просмотр')}};
  });
 };
})();
