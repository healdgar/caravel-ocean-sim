// Copyright (c) 2026 Six Cailloux, LLC. MIT.
// A real browser task boundary lets input/paint run; microtasks alone do not.
export function yieldCooperativeTask(){
  const taskScheduler=globalThis.scheduler;
  if(typeof taskScheduler?.yield==='function')return taskScheduler.yield();
  return new Promise((resolve,reject)=>{
    if(typeof globalThis.MessageChannel!=='function'){setTimeout(resolve,0);return;}
    const channel=new MessageChannel(),close=()=>{channel.port1.close();channel.port2.close();};
    channel.port1.onmessage=()=>{close();resolve();};
    channel.port1.onmessageerror=()=>{close();reject(Error('Cooperative task message failed'));};
    try{channel.port2.postMessage(null);}catch(error){close();reject(error);}
  });
}
// Validators keep their existing small checked batches. Only yield when the
// work budget expires, not once per batch: nested timer fallbacks can otherwise
// add minutes of idle time on browsers without scheduler.yield.
export function createTaskYieldBudget({budgetMs=8,now=()=>performance.now(),yieldTask=yieldCooperativeTask}={}){
  let deadline=now()+budgetMs;
  return()=>{
    if(now()<deadline)return null;
    return Promise.resolve(yieldTask()).then(()=>{deadline=now()+budgetMs;});
  };
}
// Wait until the next animation frame when visible in a browser so background streaming
// cannot starve paint with back-to-back scheduler.yield()/MessageChannel slices.
export function yieldAnimationFrame(){
  if(typeof globalThis.requestAnimationFrame==='function'&&globalThis.document?.visibilityState!=='hidden'){
    return new Promise((resolve)=>globalThis.requestAnimationFrame(()=>resolve()));
  }
  return yieldCooperativeTask();
}
export function createFrameYieldBudget({budgetMs=4.5,now=()=>performance.now()}={}){
  return createTaskYieldBudget({budgetMs,now,yieldTask:yieldAnimationFrame});
}
