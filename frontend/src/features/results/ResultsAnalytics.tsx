import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../../lib/api";
import { AlphaCell } from "../../lib/AlphaCell";
import { useToast } from "../../lib/toast";
import { useResearch } from "../../lib/store";
import "./results.css";

const n=(v:any,d=2)=>v==null?"—":Number(v).toFixed(d);
const pc=(v:any)=>v==null?"—":`${(Number(v)*100).toFixed(1)}%`;
const bps=(v:any)=>v==null?"—":`${(Number(v)*10000).toFixed(1)} bp`;
const baseline=(p:any)=>!p||p==="P0Y0M0D"||p==="P0Y";
type Row={alpha_id:string;expr:string;region:string;delay:number;universe:string;neutralization?:string;sharpe:number;fitness:number;turnover:number;returns:number;margin:number;drawdown:number;self_corr:number;prod_corr:number;powerpool_corr:number;tests_failed:number;passed:boolean;reasons:string[];test_period:string;inversion_candidate:boolean;suggested_expression:string;transfer_study_id?:number;evidence?:any;metrics?:Record<string,any>};
const useful=(r:Row)=>!!r.alpha_id&&(r.passed||r.inversion_candidate||((r.sharpe||0)>=1&&Math.abs(r.fitness||0)>=.8));
const focus=(r:Row,k:"self"|"production")=>r.evidence?.[k]?.focus ?? (k==="self"?r.self_corr:r.prod_corr);
const evidenceDone=(r:Row)=>!!r.evidence&&Object.keys(r.evidence).length>0;

export function ResultsAnalytics(){
 const {toast,toastErr}=useToast(), nav=useNavigate(), R=useResearch();
 const [rows,setRows]=useState<Row[]>([]),[sel,setSel]=useState<Row|null>(null),[q,setQ]=useState(""),[only,setOnly]=useState("useful"),[sort,setSort]=useState("fitness");
 const [pnl,setPnl]=useState<any>(null),[yearly,setYearly]=useState<any[]>([]),[busy,setBusy]=useState(""),[ledger,setLedger]=useState<any>(null),[holds,setHolds]=useState<any[]>([]);
 const load=async()=>{const [d,l,h]=await Promise.all([api.get<any>("/analytics/results?limit=1000"),api.get<any>("/analytics/ledger"),api.get<any>("/analytics/test-period")]);setRows(d.results||[]);setLedger(l.error?null:l);setHolds(h.comparisons||[]);setSel(s=>s?(d.results||[]).find((x:Row)=>x.alpha_id===s.alpha_id)||s:s)};
 useEffect(()=>{load()},[]);
 useEffect(()=>{if(R.transferStudy)setOnly("transfer")},[R.transferStudy?.id]);
 const view=useMemo(()=>rows.filter(r=>(only==="all"||only==="transfer"&&!!R.transferStudy&&r.transfer_study_id===R.transferStudy.id||only==="useful"&&useful(r)||only==="negative"&&r.inversion_candidate||only==="passed"&&r.passed||only==="failed"&&!r.passed&&!r.inversion_candidate)&&(`${r.alpha_id} ${r.expr} ${r.region}`).toLowerCase().includes(q.toLowerCase())).sort((a,b)=>sort==="sharpe"?(b.sharpe??-99)-(a.sharpe??-99):sort==="recent"?0:(b.fitness??-99)-(a.fitness??-99)),[rows,q,only,sort,R.transferStudy?.id]);
 const hold=sel?holds.find(x=>x.test_alpha_id===sel.alpha_id):null;
 const transferSummary=useMemo(()=>{if(!R.transferStudy)return null;const rr=rows.filter(x=>x.transfer_study_id===R.transferStudy!.id),groups=new Map<string,Row[]>();rr.forEach(x=>groups.set(x.expr,[...(groups.get(x.expr)||[]),x]));const stable=[...groups.values()].filter(xs=>xs.length>=R.transferStudy!.contexts.length&&xs.every(x=>x.passed)).length,consistent=[...groups.values()].filter(xs=>{const s=xs.map(x=>x.sharpe).filter(x=>x!=null);return s.every(x=>x>=0)||s.every(x=>x<=0)}).length;return{runs:rr.length,families:groups.size,stable,consistent}},[rows,R.transferStudy?.id]);
 async function open(r:Row){setSel(r);setBusy("pnl");setPnl(null);setYearly([]);const d=await api.get<any>(`/analytics/alpha/${r.alpha_id}/pnl`);setBusy("");if(d.error)return toastErr(d.error);setPnl(d.pnl);setYearly(d.yearly||[])}
 async function check(ids:string[]){ids=[...new Set(ids.filter(Boolean))];if(!ids.length)return toast("No useful alpha needs evidence.","warn");setBusy("evidence");const j=await api.post<any>("/analytics/evidence",{alpha_ids:ids,threshold:.7});if(j.error||!j.job_id){setBusy("");return toastErr(j.error||"Could not start evidence checks.")}let s:any;do{s=await api.get<any>(`/analytics/jobs/${j.job_id}`);if(s.status==="running")await new Promise(r=>setTimeout(r,1300))}while(s.status==="running");setBusy("");if(s.status!=="done")return toastErr(s.error||s.status);await load();toast(`Evidence checked for ${ids.length} alpha${ids.length===1?"":"s"}.`,"ok")}
 function negate(r:Row){R.setPending([r.suggested_expression||`-(${r.expr})`]);nav("/simulate")}
 function follow(r:Row){localStorage.setItem("ace2:gen:prompt",JSON.stringify(`Evidence-led follow-up for ${r.expr}. Sharpe ${r.sharpe}, fitness ${r.fitness}, turnover ${r.turnover}. Preserve economic meaning, vary one mechanism at a time, and state a falsification test.`));nav("/generate")}
 function evolve(r:Row){R.setEvolutionPending([r.inversion_candidate?(r.suggested_expression||`-(${r.expr})`):r.expr]);nav("/evolution")}
 async function templateNegation(r:Row){
  const expression=r.suggested_expression||`-(${r.expr})`, d=await api.post<any>("/generate/templatize",{expression});
  if(d.error)return toastErr(d.error);
  localStorage.setItem("ace2:tpl:text",JSON.stringify(d.template||expression));
  localStorage.setItem("ace2:tpl:asset-name",JSON.stringify(`Inversion study · ${r.alpha_id}`));
  nav("/templates");
 }
 function csv(){const h=["alpha_id","expression","region","delay","universe","test_period","sharpe","fitness","returns","turnover","margin","drawdown","self_corr","prod_corr","powerpool_corr","passed"];const esc=(x:any)=>`"${String(x??"").replace(/"/g,'""')}"`;const data=[h.join(","),...view.map(r=>h.map(k=>esc((r as any)[k==="expression"?"expr":k])).join(","))].join("\n");const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([data],{type:"text/csv"}));a.download="ace-evidence.csv";a.click()}
 const potential=rows.filter(r=>useful(r)&&!evidenceDone(r));
 return <div className="ra">
  <header className="ra-bar">
   <div className="ra-kpis"><b>{rows.length}</b><span>simulated</span><b>{rows.filter(r=>r.passed).length}</b><span>metric pass</span><b>{rows.filter(r=>r.inversion_candidate).length}</b><span>opposite-sign leads</span><b>{holds.length}</b><span>holdout pairs</span></div>
   <div className="ra-tools"><input placeholder="Find id, expression or region" value={q} onChange={e=>setQ(e.target.value)}/><select value={only} onChange={e=>setOnly(e.target.value)}>{R.transferStudy?<option value="transfer">Active transfer study</option>:null}<option value="useful">Potentially useful</option><option value="negative">Negative potential</option><option value="passed">Metric pass</option><option value="failed">Rejected</option><option value="all">All results</option></select><select value={sort} onChange={e=>setSort(e.target.value)}><option value="fitness">Fitness ↓</option><option value="sharpe">Sharpe ↓</option><option value="recent">Recent</option></select><button className="btn sm" disabled={!!busy||!potential.length} onClick={()=>check(potential.slice(0,50).map(r=>r.alpha_id))}>{busy==="evidence"?<><span className="spin"/>Checking…</>:`Check useful (${potential.length})`}</button><button className="btn ghost sm" onClick={csv}>CSV</button></div>
  </header>
  {ledger?.total_simulated>=200?<div className="ra-ledger">Wide-search context: {ledger.total_simulated} simulations. Treat a winner as discovery evidence until its direction survives a holdout or another regime.</div>:null}
  {transferSummary?<div className="ra-ledger">Transfer #{R.transferStudy!.id}: {transferSummary.runs} context runs · {transferSummary.families} expression families · {transferSummary.consistent} direction-consistent · {transferSummary.stable} passed every required context.</div>:null}
  <div className="ra-main">
   <section className="ra-list"><div className="ra-row ra-head"><span>Alpha / configuration</span><span>Mode</span><span>Sharpe</span><span>Fitness</span><span>Return</span><span>Turn</span><span>Margin</span><span>DD</span><span>Self</span><span>Prod</span><span>Pool</span><span>Status</span></div>
    <div className="ra-scroll">{view.map((r,i)=><button key={`${r.alpha_id}-${i}`} className={`ra-row ${sel?.alpha_id===r.alpha_id?"selected":""}`} onClick={()=>open(r)}>
      <span className="ra-alpha"><b>{r.alpha_id||"local"}{r.transfer_study_id?<i> · transfer #{r.transfer_study_id}</i>:null}</b><AlphaCell expr={r.expr} max={52}/><small>{r.region} · D{r.delay} · {r.universe} · {r.neutralization||"—"}</small></span>
      <span><i className={`mode ${baseline(r.test_period)?"base":"hold"}`}>{baseline(r.test_period)?"Baseline":r.test_period}</i></span><span>{n(r.sharpe)}</span><span>{n(r.fitness)}</span><span>{pc(r.returns)}</span><span>{pc(r.turnover)}</span><span>{bps(r.margin)}</span><span>{pc(r.drawdown)}</span><span>{n(focus(r,"self"))}</span><span>{n(focus(r,"production"))}</span><span>{n(r.powerpool_corr)}</span><span className={r.passed?"good":r.inversion_candidate?"warn":"bad"}>{r.passed?"Metric pass":r.inversion_candidate?"Invert & test":"Rejected"}</span>
    </button>)}</div>
   </section>
   <aside className="ra-detail">{!sel?<Welcome holds={holds}/>:<Dossier r={sel} pnl={pnl} yearly={yearly} hold={hold} busy={busy} check={()=>check([sel.alpha_id])} negate={()=>negate(sel)} templateNegation={()=>templateNegation(sel)} follow={()=>follow(sel)} evolve={()=>evolve(sel)}/>}</aside>
  </div>
 </div>
}

function Welcome({holds}:{holds:any[]}){return <div className="ra-empty"><b>Select an alpha to review its complete evidence.</b><span>Each row is evaluated independently against BRAIN self, production, power-pool and submission checks. There is no candidate correlation matrix.</span>{holds.length?<span>{holds.length} baseline/holdout comparison{holds.length===1?" is":"s are"} ready.</span>:<span>For holdout evidence, simulate the same expression and settings once with no test period and once with a test-period preset.</span>}</div>}

function Dossier({r,pnl,yearly,hold,busy,check,negate,templateNegation,follow,evolve}:{r:Row;pnl:any;yearly:any[];hold:any;busy:string;check:()=>void;negate:()=>void;templateNegation:()=>void;follow:()=>void;evolve:()=>void}){
 const ev=r.evidence||{}, tests=ev.submission_tests||[], d=pnl?.diagnostics||{};
 const verdict=readiness(r,pnl,yearly,tests);
 const stats=[['Sharpe',n(r.sharpe)],['Fitness',n(r.fitness)],['Returns',pc(r.returns)],['Turnover',pc(r.turnover)],['Margin',bps(r.margin)],['Drawdown',pc(r.drawdown)]];
 return <><div className="ra-detail-head"><div><b>{r.alpha_id}</b><span>{baseline(r.test_period)?"Baseline / full in-sample evaluation":`Test-period run · ${r.test_period}`}</span></div><button className="btn sm" disabled={busy==="evidence"} onClick={check}>{busy==="evidence"?<span className="spin"/>:null}{evidenceDone(r)?"Refresh evidence":"Check evidence"}</button></div>
  <div className="metric-strip">{stats.map(([a,b])=><span key={a}><small>{a}</small><b>{b}</b></span>)}</div>
  <div className={`submission-verdict ${verdict.tone}`}><div><small>SUBMISSION READINESS</small><b>{verdict.title}</b></div><span>{verdict.detail}</span></div>
  {r.metrics&&Object.keys(r.metrics).length>6?<div className="all-metrics">{Object.entries(r.metrics).filter(([k])=>!['sharpe','fitness','returns','turnover','margin','drawdown'].includes(k)).map(([k,v])=><span key={k}><small>{k.replace(/_/g,' ')}</small><b>{typeof v==='number'?n(v):String(v??'—')}</b></span>)}</div>:null}
  <div className="scope-note">{baseline(r.test_period)?"No test period was used. Judge this run from its reported in-sample metrics; do not describe it as holdout evidence.":hold?`Matched baseline Sharpe ${n(hold.baseline_sharpe)} → holdout ${n(hold.test_sharpe)} · ${hold.sharpe_retention==null?"no retention ratio":pc(hold.sharpe_retention)} · ${hold.assessment}`:"This is a test-period run, but no matching baseline exists yet. Simulate the same expression and configuration without a test period to measure retention."}</div>
  <h4>Signed correlation evidence</h4><div className="corr-grid"><Corr title="Self" x={ev.self} fallback={r.self_corr}/><Corr title="Production" x={ev.production} fallback={r.prod_corr}/><Corr title="Power pool" x={{focus:r.powerpool_corr}} fallback={r.powerpool_corr}/></div>
  {r.inversion_candidate?<div className="invert">The raw direction is negative. The minimum signed correlation is the relevant side. Negation is a new hypothesis and must be simulated.<span><button className="btn sm" onClick={negate}>Simulate negation</button><button className="btn ghost sm" onClick={templateNegation}>Open as template</button></span></div>:null}
  <h4>PnL behaviour</h4>{busy==="pnl"?<div><span className="spin"/> Loading…</div>:pnl?.points?.length?<><Spark points={pnl.points}/><div className="diag"><span>{d.start} → {d.end}</span><span>{d.calendar_years} calendar years</span><span>{d.observations} observations</span><span>{pc(d.positive_days)} positive days</span><span>{d.longest_loss_streak} day longest loss streak</span><span>PnL-implied Sharpe {n(d.pnl_implied_sharpe)}</span><span>max PnL drawdown {n(pnl.max_drawdown,0)}</span></div></>:<div className="mut">No PnL series returned.</div>}
  {tests.length?<><h4>BRAIN submission checks</h4><div className="checks">{tests.map((t:any,i:number)=><div key={i}><b>{String(t.test||t.name||`Check ${i+1}`).replace(/_/g,' ')}</b><span className={String(t.result).toUpperCase()==="PASS"?"good":"warn"}>{t.result||n(t.value)}</span><small>{t.message||Object.entries(t).filter(([k])=>!['test','name','result','message'].includes(k)).map(([k,v])=>`${k}: ${v}`).join(' · ')}</small></div>)}</div></>:null}
  {yearly.length?<><h4>Year-by-year stability</h4><div className="year-scroll"><table><thead><tr>{Object.keys(yearly[0]).filter(k=>k!=="alpha_id").map(k=><th key={k}>{k}</th>)}</tr></thead><tbody>{yearly.map((y,i)=><tr key={i}>{Object.keys(yearly[0]).filter(k=>k!=="alpha_id").map(k=><td key={k}>{typeof y[k]==="number"?n(y[k]):String(y[k])}</td>)}</tr>)}</tbody></table></div></>:null}
  <div className="ra-actions"><button className="btn ghost sm" onClick={follow}>Research follow-up</button><button className="btn ghost sm" onClick={evolve}>Evolution study</button></div>
 </>
}
function Corr({title,x,fallback}:{title:string;x:any;fallback:any}){const f=x?.focus??fallback;return <div><b>{title}</b><span>min {n(x?.min)}</span><span>max {n(x?.max)}</span><strong className={f!=null&&Math.abs(f)>=.7?"bad":"good"}>focus {n(f)}</strong></div>}
function readiness(r:Row,pnl:any,yearly:any[],tests:any[]){
 const points=(pnl?.points||[]).map((x:any)=>Number(x.pnl)).filter(Number.isFinite),flat=points.length<2||Math.max(...points)-Math.min(...points)<=1e-9;
 const yearlyPnl=yearly.map((y:any)=>{const k=Object.keys(y).find(x=>x.toLowerCase()==="pnl");return k==null?null:Number(y[k])}).filter((x:any)=>x!=null&&Number.isFinite(x));
 const zeroYears=yearlyPnl.filter((x:any)=>Math.abs(x)<=1e-9).length,brainFail=tests.some((t:any)=>String(t.result).toUpperCase()==="FAIL");
 const prod=focus(r,"production"),corrReady=prod!=null&&Number.isFinite(Number(prod)),corrSafe=corrReady&&Math.abs(Number(prod))<.7;
 if(r.inversion_candidate)return{tone:"potential",title:"Potentially useful negative direction",detail:`|Sharpe| ${n(Math.abs(r.sharpe))} and |Fitness| ${n(Math.abs(r.fitness))} meet the 1.00 / 0.80 research floor. Negation may help, but it must be simulated as a separate alpha before submission.`};
 if(!pnl?.points?.length)return{tone:"incomplete",title:"Readiness incomplete",detail:"Load the PnL and yearly record to verify that the curve moves and every reported in-sample year contains nonzero PnL."};
 if(flat||zeroYears)return{tone:"blocked",title:"Not submittable from current evidence",detail:flat?"The returned PnL is flat or has no measurable range.":`${zeroYears} reported year${zeroYears===1?" has":"s have"} zero PnL.`};
 if(!evidenceDone(r)||!corrReady)return{tone:"incomplete",title:"Needs BRAIN evidence checks",detail:"Metrics and PnL are usable, but production correlation and submission checks must be fetched before calling it submittable."};
 if(!r.passed||brainFail||!corrSafe)return{tone:"blocked",title:"Not submittable from current evidence",detail:brainFail?"At least one BRAIN submission check failed.":!corrSafe?`Absolute production correlation ${n(Math.abs(Number(prod)))} is at or above 0.70.`:"One or more metric gates failed."};
 return{tone:"ready",title:"Submittable on the evidence currently available",detail:"Metric gates pass, yearly PnL is nonzero, the PnL is not flat, production correlation is below 0.70 and no fetched BRAIN check failed. BRAIN remains the final authority at submission."};
}
function Spark({points}:{points:any[]}){const ys=points.map(p=>p.pnl),lo=Math.min(...ys),hi=Math.max(...ys),rg=hi-lo||1,path=points.map((p,i)=>`${i/Math.max(1,points.length-1)*500},${70-(p.pnl-lo)/rg*66}`).join(' ');return <svg className="ra-chart" viewBox="0 0 500 70" preserveAspectRatio="none"><polyline points={path} fill="none" stroke="var(--acc)" strokeWidth="1.5" vectorEffect="non-scaling-stroke"/></svg>}
