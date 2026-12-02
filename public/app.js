let mode="login";
const form=document.querySelector("#auth-form"), feedback=document.querySelector("#feedback"), panel=document.querySelector("#auth-panel"), profile=document.querySelector("#profile-panel");
document.querySelectorAll(".tab").forEach(button=>button.addEventListener("click",()=>{mode=button.dataset.mode;document.querySelectorAll(".tab").forEach(b=>b.classList.toggle("active",b===button));form.querySelector('[name="password"]').autocomplete=mode==="register"?"new-password":"current-password";document.querySelector("#submit").innerHTML=mode==="register"?'Crear mi cuenta <span>→</span>':'Entrar al país <span>→</span>';feedback.textContent="";}));
async function api(url,options={}){const response=await fetch(url,{...options,headers:{"Content-Type":"application/json",...(options.headers||{})}});const data=await response.json().catch(()=>({error:"Respuesta inválida del servidor."}));if(!response.ok)throw new Error(data.error||"No se pudo completar la operación.");return data}
function showProfile(data){panel.classList.add("hidden");profile.classList.remove("hidden");document.querySelector("#player-email").textContent=data.account.email;document.querySelector("#player-name").textContent=data.character?.display_name||"Personaje";document.querySelector("#display-name").value=data.character?.display_name||"";api("/api/world/summary").then(w=>document.querySelector("#world-summary").textContent=w.message+" · "+w.provinces+" territorios en el catálogo inicial.").catch(()=>{});}
form.addEventListener("submit",async e=>{e.preventDefault();const button=document.querySelector("#submit");button.disabled=true;feedback.textContent="";const body=Object.fromEntries(new FormData(form));try{const data=await api(mode==="register"?"/api/auth/register":"/api/auth/login",{method:"POST",body:JSON.stringify(body)});showProfile(data)}catch(error){feedback.textContent=error.message}finally{button.disabled=false}});
document.querySelector("#save-name").addEventListener("click",async()=>{try{const data=await api("/api/character",{method:"PATCH",body:JSON.stringify({displayName:document.querySelector("#display-name").value})});showProfile(data)}catch(error){alert(error.message)}});
document.querySelector("#logout").addEventListener("click",async()=>{await api("/api/auth/logout",{method:"POST"});profile.classList.add("hidden");panel.classList.remove("hidden");form.reset()});
api("/api/auth/me").then(showProfile).catch(()=>{});
let worldCatalog=[];
async function loadMap(){
 const [catalog,location]=await Promise.all([api("/api/world/provinces"),api("/api/world/location")]);
 worldCatalog=catalog.provinces;
 const provinceSelect=document.querySelector("#province-select");
 provinceSelect.innerHTML=worldCatalog.map(p=>'<option value="'+p.id+'">'+p.name+'</option>').join("");
 provinceSelect.value=location.province.id;
 renderLocalities(location.locality.id);
 document.querySelector("#current-location").textContent=location.locality.name+" · "+location.province.name;
}
function renderLocalities(selected=""){
 const province=worldCatalog.find(p=>p.id===document.querySelector("#province-select").value);
 const select=document.querySelector("#locality-select");
 select.innerHTML=province.localities.map(l=>'<option value="'+l.id+'">'+l.name+'</option>').join("");
 if(selected && province.localities.some(l=>l.id===selected)) select.value=selected;
}
document.querySelector("#province-select").addEventListener("change",()=>renderLocalities());
document.querySelector("#change-location").addEventListener("click",async()=>{
 const feedback=document.querySelector("#map-feedback");feedback.textContent="";
 try{const result=await api("/api/travel",{method:"POST",body:JSON.stringify({provinceId:document.querySelector("#province-select").value,localityId:document.querySelector("#locality-select").value})});feedback.textContent="Viaje iniciado hacia "+result.destination+". Llegada estimada en "+result.minutes+" min.";loadTravel();}
 catch(error){feedback.textContent=error.message}
});
const originalShowProfile=showProfile;
showProfile=function(data){originalShowProfile(data);loadMap().catch(error=>{document.querySelector("#map-feedback").textContent=error.message})};

async function loadTravel(){
 try{const t=await api("/api/travel");const el=document.querySelector("#travel-status");if(t.status==="in_transit"){el.textContent="En camino hacia "+(t.destination?.locality?.name||"tu destino")+". Llegada: "+new Date(t.arrivalAt).toLocaleTimeString();}else if(t.status==="arrived"){el.textContent="Has llegado a tu destino.";const loc=await api("/api/world/location");document.querySelector("#current-location").textContent=loc.locality.name+" · "+loc.province.name;}else{el.textContent="Sin viajes activos.";}}catch(e){}
}
async function loadPhone(){
 try{const p=await api("/api/phone");document.querySelector("#phone-model").textContent=p.model.name;document.querySelector("#battery-value").textContent=Math.round(p.batteryPercent)+"%";document.querySelector("#battery-level").style.width=p.batteryPercent+"%";document.querySelector("#phone-state").textContent=p.poweredOn?"Encendido":"Apagado";document.querySelector("#phone-note").textContent=p.note;document.querySelector("#phone-apps").innerHTML=p.apps.map(a=>'<span class="app-chip">'+a+'</span>').join("");document.querySelector("#phone-power").textContent=p.poweredOn?"Apagar teléfono":"Encender teléfono";document.querySelector("#phone-power").disabled=p.batteryPercent<=0&&!p.poweredOn;}catch(e){}
}
document.querySelector("#phone-power").addEventListener("click",async()=>{try{const current=await api("/api/phone");await api("/api/phone/power",{method:"POST",body:JSON.stringify({poweredOn:!current.poweredOn})});loadPhone();}catch(e){document.querySelector("#phone-note").textContent=e.message;}});
setInterval(()=>{if(!profile.classList.contains("hidden")){loadPhone();loadTravel();}},15000);
const previousShowProfile=showProfile;
showProfile=function(data){previousShowProfile(data);loadPhone();loadTravel();};
