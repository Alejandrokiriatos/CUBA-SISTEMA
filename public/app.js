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
 try{const result=await api("/api/world/location",{method:"POST",body:JSON.stringify({provinceId:document.querySelector("#province-select").value,localityId:document.querySelector("#locality-select").value})});document.querySelector("#current-location").textContent=result.locality.name+" · "+result.province.name;feedback.textContent=result.note;}
 catch(error){feedback.textContent=error.message}
});
const originalShowProfile=showProfile;
showProfile=function(data){originalShowProfile(data);loadMap().catch(error=>{document.querySelector("#map-feedback").textContent=error.message})};
