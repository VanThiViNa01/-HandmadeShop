import test from 'node:test'
import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import { submitHandmade } from '../src/services/handmadeSubmit.js'
const form={product_type:'Túi len',title:'Túi len test',description:'Ý tưởng sản phẩm',color:'Tím',size:'20 cm',quantity:'2',expected_budget:'250000',desired_date:'2026-12-01'}
function fixture(){
 const memory=new Map(),calls=[];let fail=false
 let getCalls=0
 return {calls,memory,getCalls:()=>getCalls,setFail:v=>{fail=v},storage:{getItem:k=>memory.get(k)||null,setItem:(k,v)=>memory.set(k,v),removeItem:k=>memory.delete(k)},api:{
  get:async()=>{getCalls++;return {data:{success:true,data:{mode:'v2'}}}},
  post:async(path,payload,options)=>{
   calls.push({path,entries:[...payload.entries()],options})
   if(fail)throw Error('Network response lost')
   return {data:{success:true,data:{requestId:'50',requestCode:'TEST_WEB'},request:{id:3}}}
  }
 }}
}
test('legacy sends original form and all images to unchanged route',async()=>{const f=fixture(),image=new File(['image'],'reference.png',{type:'image/png'});const r=await submitHandmade({...f,form,images:[image],enableTestV2:false,actorId:22});assert.equal(r.id,3);assert.equal(f.calls[0].path,'/custom-requests');for(const [k,v]of Object.entries(form))assert.equal(f.calls[0].entries.find(([name])=>name===k)[1],v);assert.equal(f.calls[0].entries.at(-1)[0],'images')});
test('legacy sends original references and selected AI option two (index one)',async()=>{const f=fixture(),image=new File(['reference'],'reference.png',{type:'image/png'});await submitHandmade({...f,form,images:[image],aiPreviewId:'preview-id',aiOptionIndex:1,aiSelectionRequired:true,enableTestV2:false,actorId:22});const entries=f.calls[0].entries;assert(entries.some(([name,value])=>name==='images'&&value===image));assert.equal(entries.find(([name])=>name==='ai_preview_id')[1],'preview-id');assert.equal(entries.find(([name])=>name==='ai_option_index')[1],'1')});
test('selected AI sample with missing preview data is rejected before any request',async()=>{for(const args of [{aiPreviewId:'',aiOptionIndex:1},{aiPreviewId:'preview-id',aiOptionIndex:undefined},{aiPreviewId:'preview-id',aiOptionIndex:3}]){const f=fixture();await assert.rejects(submitHandmade({...f,form,images:[],...args,aiSelectionRequired:true,enableTestV2:false,actorId:22}),/Mẫu AI đã chọn thiếu thông tin/);assert.equal(f.calls.length,0)}});
test('legacy route remains the only create path even if stale V2 flags are supplied',async()=>{const f=fixture();const r=await submitHandmade({...f,form,images:[],enableTestV2:true,actorId:22,storage:f.storage,cryptoApi:webcrypto});assert.equal(r.id,3);assert.equal(f.calls[0].path,'/custom-requests');assert.equal(f.getCalls(),0);assert.equal(f.memory.size,0)});

test('original form blocks oversized image selection and double submit without changing its fields',async()=>{
 const fs=await import('node:fs/promises'),{pathToFileURL}=await import('node:url')
 const {createRequire}=await import('node:module'),require=createRequire(import.meta.url)
 const React=(await import('react')).default,{transformWithOxc}=await import('vite')
 const states=[],refs=[];let cursor=0,refCursor=0,calls=0,resolve,navigated
 const oldStorage=globalThis.localStorage,oldSession=globalThis.sessionStorage
 globalThis.localStorage={getItem:key=>key==='token'?'TEST_ONLY_TOKEN':JSON.stringify({id:22})}
 globalThis.sessionStorage={getItem:()=>null,setItem(){},removeItem(){}}
 globalThis.__createFormHooks={useState(initial){const i=cursor++;if(!(i in states))states[i]=initial;return [states[i],v=>{states[i]=v}]},useRef(initial){const i=refCursor++;return refs[i]||=( {current:initial} )},useMemo:fn=>fn(),useEffect:()=>{}}
 globalThis.__createFormSubmit=async args=>{calls++;assert.equal(args.images.length,1);assert.equal(args.form.color,'Tím');return new Promise(r=>{resolve=r})}
 globalThis.__ideaService={mergeIdeaSuggestions:(_current,suggestions)=>suggestions,requestHandmadeIdeaAnalysis:async()=>({})}
 globalThis.__createFormNavigate=value=>{navigated=value}
 let code=await fs.readFile(new URL('../src/pages/CustomRequest.jsx',import.meta.url),'utf8')
 code=code.replace("import './CustomRequestSimple.css'", '').replace("import { useEffect, useMemo, useRef, useState } from 'react'",'const {useEffect,useMemo,useRef,useState}=globalThis.__createFormHooks')
  .replace("import { Link, useNavigate } from 'react-router-dom'","const Link=props=>React.createElement('a',props);const useNavigate=()=>globalThis.__createFormNavigate")
  .replace("import api from '../services/api'",'const api={}')
  .replace("import { submitHandmade } from '../services/handmadeSubmit'",'const submitHandmade=globalThis.__createFormSubmit')
  .replace("import { mergeIdeaSuggestions, requestHandmadeIdeaAnalysis } from '../services/handmadeIdeaSuggestions'",'const {mergeIdeaSuggestions,requestHandmadeIdeaAnalysis}=globalThis.__ideaService')
   .replace("import { getImageSrc } from '../utils/imageUrl'",'const getImageSrc=value=>value')
  .replaceAll('import.meta.env.VITE_HANDMADE_COMBINED_ENABLED',"'false'").replaceAll('import.meta.env.VITE_HANDMADE_TEST_CREATE_V2',"'true'")
 const output=await transformWithOxc(code,'CustomRequest.jsx',{jsx:{runtime:'classic'}})
 const Component=(await import('data:text/javascript;base64,'+Buffer.from('import React from '+JSON.stringify(pathToFileURL(require.resolve('react')).href)+';\n'+output.code).toString('base64'))).default
 const render=()=>{cursor=0;refCursor=0;return Component()}
 const find=(node,predicate)=>{if(!node||typeof node!=='object')return null;if(predicate(node))return node;for(const child of React.Children.toArray(node.props?.children)){const found=find(child,predicate);if(found)return found}return null}
 try{
  let node=render(),file=new File(['image'],'ref.png',{type:'image/png'})
  assert.equal(find(node,n=>n.type==='button'&&['Tạo 1 ảnh (test)','Đặt lại giới hạn nội bộ'].includes(n.props.children)),null)
  find(node,n=>n.type==='input'&&n.props.name==='images').props.onChange({target:{files:Array(6).fill(file)}})
  node=render();await find(node,n=>n.type==='form').props.onSubmit({preventDefault(){}});assert.equal(calls,0);assert.match(states[4],/5 ảnh/)
  find(node,n=>n.type==='input'&&n.props.name==='images').props.onChange({target:{files:[file]}})
  states[0]={...form};node=render();const submit=find(node,n=>n.type==='form').props.onSubmit
  const first=submit({preventDefault(){}});await submit({preventDefault(){}});assert.equal(calls,1)
  assert.equal(find(render(),n=>n.type==='button'&&n.props.type==='submit').props.disabled,true)
  resolve({id:'52',request_code:'TEST'});await first;assert.equal(navigated,'/custom-requests/52')
 }finally{if(oldStorage===undefined)delete globalThis.localStorage;else globalThis.localStorage=oldStorage;if(oldSession===undefined)delete globalThis.sessionStorage;else globalThis.sessionStorage=oldSession;delete globalThis.__createFormHooks;delete globalThis.__createFormSubmit;delete globalThis.__createFormNavigate;delete globalThis.__ideaService}
});
