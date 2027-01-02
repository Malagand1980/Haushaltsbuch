/* Abgleich mit einer Google-Tabelle im eigenen Google-Konto der jeweiligen Person.
   - Berechtigung nur „drive.file“: Die App sieht ausschließlich Dateien, die sie selbst angelegt hat. Es gibt keinen Server dazwischen.
   - localStorage bleibt der Arbeitsstand. G.done merkt sich den zuletzt abgeglichenen Stand je Buchung, G.kat je Kategorie.
     Daran erkennt die App, ob etwas in der App oder in der Tabelle geändert wurde. Bei beidem gewinnt die App.
   - Der Zugang von Google gilt eine Stunde und wird nicht gespeichert. Danach holt ihn die App beim nächsten Fingertipp neu
     (z. B. „Buchung speichern“), denn ohne Fingertipp blockiert der Browser das Google-Fenster.
   Die Client-ID ist nicht geheim, der Clientschlüssel gehört nicht hierher. */
const GOOGLE_CLIENT_ID="721643156378-j3krrvj10tq1qcsl3ru1ujbip3qnmr8e.apps.googleusercontent.com";

(()=>{
const SCOPE="https://www.googleapis.com/auth/drive.file";
const DRIVE="https://www.googleapis.com/drive/v3/files",SHEETS="https://sheets.googleapis.com/v4/spreadsheets/";
// Feste Blatt-IDs aus vorlage.json. So findet die App die Blätter auch, wenn jemand sie umbenennt.
const DASHBOARD=101,BUDGET=102,BUCHUNGEN=11909977,EINSTELLUNGEN=104,KAT_PLATZ=100;
const G=Object.assign({an:false,mail:"",datei:"",done:{},kat:{},fertig:false,loeschen:false},JSON.parse(localStorage.getItem("hb_google")||"null"));
let token=null,ablauf=0,laeuft=false,nochmal=false,abgemeldet=0;
const merken=()=>localStorage.setItem("hb_google",JSON.stringify(G));
const fehler=(code,text)=>Object.assign(new Error(text||code),{code});

// --- Anmeldung ---
function bibliothek(){
 if(window.google?.accounts?.oauth2)return;
 $("gis")?.remove();
 const s=document.createElement("script");s.id="gis";s.src="https://accounts.google.com/gsi/client";s.async=true;document.head.append(s);
}
// Muss ohne Umweg aus einem Fingertipp heraus aufgerufen werden
function anmelden(){
 if(token&&Date.now()<ablauf)return Promise.resolve();
 return new Promise((ok,nein)=>{
  if(!window.google?.accounts?.oauth2){bibliothek();nein(fehler(navigator.onLine?"bibliothek":"netz"));return;}
  google.accounts.oauth2.initTokenClient({
   client_id:GOOGLE_CLIENT_ID,scope:SCOPE,prompt:"",login_hint:G.mail||undefined,
   callback:r=>{
    if(r.error||!r.access_token){nein(fehler("abgelehnt"));return;}
    if(!google.accounts.oauth2.hasGrantedAllScopes(r,SCOPE)){nein(fehler("recht"));return;}
    token=r.access_token;ablauf=Date.now()+(r.expires_in-60)*1000;ok();
   },
   error_callback:e=>nein(fehler(e?.type==="popup_failed_to_open"?"popup":"abgelehnt"))
  }).requestAccessToken();
 });
}

// --- Google-Schnittstellen ---
async function api(methode,url,daten){
 let a;
 try{a=await fetch(url,{method:methode,headers:{Authorization:"Bearer "+token,...(daten&&{"Content-Type":daten instanceof Blob?daten.type:"application/json"})},body:daten instanceof Blob?daten:daten&&JSON.stringify(daten)});}
 catch{throw fehler("netz");}
 if(a.ok)return a.json();
 if(a.status===401){token=null;throw fehler("abgelaufen");}
 if(a.status===404)throw fehler("fehlt");
 const text=await a.json().then(r=>r.error.message,()=>"");
 throw fehler("google",a.status+(text?": "+text.slice(0,120):""));
}
const umbauen=anfragen=>api("POST",SHEETS+G.datei+":batchUpdate",{requests:anfragen});
async function blaetter(){
 const r=await api("GET",SHEETS+G.datei+"?fields=sheets(properties(sheetId,title,gridProperties.rowCount),charts(chartId,position,spec.title))");
 return new Map(r.sheets.map(s=>[s.properties.sheetId,{...s.properties,diagramme:s.charts||[]}]));
}
// Nimmt die gemerkte Tabelle, sonst eine früher angelegte (neues Handy), sonst entsteht eine neue
async function tabelleFinden(){
 if(G.datei){
  const da=await api("GET",DRIVE+"/"+G.datei+"?fields=trashed").then(d=>!d.trashed,e=>{if(e.code==="fehlt")return false;throw e;});
  if(da)return;
 }
 const suche="trashed=false and appProperties has { key='haushaltsbuch' and value='1' }";
 const r=await api("GET",DRIVE+"?orderBy=createdTime&fields=files(id)&q="+encodeURIComponent(suche));
 const d=r.files[0]||await api("POST",DRIVE+"?fields=id",{name:"Haushaltsbuch",mimeType:"application/vnd.google-apps.spreadsheet",appProperties:{haushaltsbuch:"1"}});
 G.datei=d.id;G.done={};G.kat={};G.fertig=G.alt=false;merken();
}
// Füllt eine leere Datei mit den Blättern aus vorlage.json. Google führt das ganz oder gar nicht aus.
const vorlage=()=>fetch("vorlage.json").then(a=>{if(!a.ok)throw fehler("netz");return a.json();},()=>{throw fehler("netz");});
async function vorlageEinrichten(alt){
 const v=await vorlage();
 // Zuerst die Sprache, denn davon hängt ab, wie Google die Formeln liest
 await umbauen([{updateSpreadsheetProperties:{properties:v.tabelle.properties,fields:"locale,timeZone"}}]);
 await umbauen([
  ...v.tabelle.sheets.map(s=>({addSheet:{properties:s.properties}})),
  ...[...alt.keys()].map(sheetId=>({deleteSheet:{sheetId}})),
  ...v.anfragen,
  zellen(DASHBOARD,1,9,[[new Date().getFullYear()]])
 ]);
}
const wert=w=>w===""||w==null?{}:{userEnteredValue:typeof w==="number"?{numberValue:w}:{stringValue:String(w)}};
const zellen=(sheetId,rowIndex,columnIndex,zeilen)=>({updateCells:{start:{sheetId,rowIndex,columnIndex},fields:"userEnteredValue",rows:zeilen.map(z=>({values:z.map(wert)}))}});

// --- Umrechnen zwischen App und Tabelle ---
const seriell=d=>{const [j,m,t]=d.split("-").map(Number);return Math.round((Date.UTC(j,m-1,t)-Date.UTC(1899,11,30))/864e5);};
const ausSeriell=n=>new Date(Date.UTC(1899,11,30)+Math.floor(n)*864e5).toISOString().slice(0,10);
const alsZeile=d=>[seriell(d.datum),d.beschr,d.kat,d.monat,d.betrag,d.id];
const stand=d=>JSON.stringify([d.datum,d.beschr,d.kat,d.monat,d.betrag]);
// null, solange in der Zeile noch etwas Nötiges fehlt
function ausZeile(z){
 const [tag,beschr,kat,monat,betrag,id]=z;
 if(typeof tag!=="number"||tag<1||tag>2e5||typeof betrag!=="number"||!(betrag>0)||!String(kat).trim())return null;
 const datum=ausSeriell(tag);
 return {id:String(id).trim(),datum,beschr:String(beschr).trim(),kat:String(kat).trim(),monat:MON.includes(monat)?monat:MON[+datum.slice(5,7)-1],betrag:Math.round(betrag*100)/100};
}

// Eine früher abgeglichene Kategorie steht nicht mehr in der Tabelle: Ein anderes Gerät hat sie umbenannt. Den neuen Namen verraten
// die hier unveränderten Buchungen, die in der Tabelle jetzt unter einer hier noch unbekannten Kategorie stehen.
function neuerKatName(alt,tab,buchungen){
 const inApp=new Map(daten.filter(d=>d.kat===alt&&G.done[d.id]===stand(d)).map(d=>[d.id,d])),anzahl={};
 for(const z of buchungen){
  const name=String(z[2]).trim();
  if(name!==alt&&inApp.has(String(z[5]).trim())&&tab.some(t=>t.name===name)&&(!katFinden(name)||katFinden(name).name===alt))anzahl[name]=(anzahl[name]||0)+1;
 }
 return Object.keys(anzahl).sort((a,b)=>anzahl[b]-anzahl[a])[0];
}
// Übernimmt die Umbenennung. Auch G.done, sonst gälten die Buchungen als in der App geändert und überschrieben die Tabelle.
function umbenennungHolen(k,name){
 const alt=k.name,gewaehlt=$("kat").value===alt,gleich=daten.filter(d=>d.kat===alt&&G.done[d.id]===stand(d));
 katUmbenennen(k,name);
 for(const d of gleich)G.done[d.id]=stand(d);
 G.kat[k.id]={...G.kat[k.id],name};merken();
 if(gewaehlt)gruppenAuswahl($("kat"),name);
}
// Gleicht die Kategorien ab. Ergebnis: neuer Inhalt für Einstellungen!B6:D105 und Umbenennungen [alt, neu]
function kategorienAbgleichen(zeilen,buchungen){
 const tab=zeilen.filter(z=>String(z[0]||"").trim()).map(z=>({name:String(z[0]).trim(),gruppe:GRUPPEN.includes(z[1])?z[1]:"Variable Kosten",aktiv:z[2]!=="nein"}));
 const suche=name=>tab.find(t=>t.name.toLowerCase()===name.toLowerCase());
 const umbenannt=[],bekannt=tab.length>0;
 // Neues Handy ohne Buchungen: die Kategorien aus der Tabelle statt der Startliste nehmen
 if(tab.length&&!daten.length&&!Object.keys(G.kat).length)kategorien=[];
 for(const k of [...kategorien]){
  const vor=G.kat[k.id];
  if(vor&&vor.name===k.name&&bekannt&&!tab.some(t=>t.name===k.name)){ // hier unverändert, in der Tabelle weg
   const name=suche(k.name)?.name||neuerKatName(k.name,tab,buchungen);
   if(name){umbenannt.push([k.name,name]);umbenennungHolen(k,name);}
   // Ohne Buchungen ist der neue Name nicht zu erkennen: Die alte Kategorie geht, die neue kommt unten dazu
   else if(!buchungen.some(z=>String(z[2]).trim()===k.name)&&!daten.some(d=>d.kat===k.name&&G.done[d.id]!==stand(d))){kategorien=kategorien.filter(x=>x!==k);continue;}
  }
  if(vor&&vor.name!==k.name){const t=suche(vor.name);umbenannt.push([vor.name,k.name]);if(t&&!suche(k.name))t.name=k.name;}
  const t=suche(k.name);
  if(!t){tab.push({name:k.name,gruppe:k.gruppe,aktiv:k.aktiv});continue;}
  t.name=k.name;
  for(const f of ["gruppe","aktiv"]){if(vor&&vor[f]===k[f])k[f]=t[f];else t[f]=k[f];} // in der App unverändert: Tabelle gilt
 }
 for(const t of tab)if(!katFinden(t.name))kategorien.push({id:neueId(),...t});
 if(tab.length>KAT_PLATZ)throw fehler("google","In die Tabelle passen höchstens "+KAT_PLATZ+" Kategorien");
 return {inhalt:Array.from({length:KAT_PLATZ},(_,i)=>tab[i]?[tab[i].name,tab[i].gruppe,tab[i].aktiv?"ja":"nein"]:["","",""]),umbenannt};
}
// Fehlt eine Buchung in der Tabelle, gilt sie nur dann als dort oder auf einem anderen Gerät gelöscht, wenn sie genau so
// schon einmal nachweislich in der Tabelle stand. Neue, noch nicht übertragene Buchungen haben keinen Eintrag in G.done.
function warAbgeglichen(d,umbenannt){
 const s=G.done[d.id];
 return !!s&&(s===stand(d)||umbenannt.some(([alt,neu])=>neu===d.kat&&s===stand({...d,kat:alt})));
}
// Fehlen auffällig viele, wurde die Tabelle vielleicht versehentlich geleert. Beim ersten Mal nach der Umstellung auf
// Version 11 immer fragen, denn bis dahin konnten Buchungen unbemerkt in der Tabelle fehlen.
// Die Frage kommt erst nach der Übertragung. Bis zur Antwort bleiben diese Buchungen in App, Tabelle und G.done, wie sie sind.
const loeschenErlaubt=weg=>G.loeschen&&weg.size<=5;
let ungeklaert=new Set(),fragt=false;
async function ungeklaertFragen(){
 if(fragt)return;
 fragt=true;melden("Einige Buchungen fehlen in der Google-Tabelle.");
 const ids=ungeklaert,weg=daten.filter(d=>ids.has(d.id)),eine=weg.length===1;
 const liste=weg.slice(0,5).map(d=>datumDE(d.datum)+" "+(d.beschr||d.kat)+", "+euro(d.betrag)).join("\n")+(weg.length>5?"\n…":"");
 const ja=await fragen((eine?"Eine Buchung aus der App steht":weg.length+" Buchungen aus der App stehen")+" nicht mehr in der Google-Tabelle",
  liste+"\n\nBeim Behalten "+(eine?"wird sie":"werden sie")+" wieder in die Tabelle eingetragen.","Auch in der App löschen","Behalten");
 fragt=false;
 if(ja){daten=daten.filter(d=>!ids.has(d.id));sichern();anzeigen();}
 else{for(const id of ids)delete G.done[id];merken();} // gelten damit als neu
 googleAbgleich();
}
// Gleicht die Buchungen ab. Ergebnis: neuer Inhalt für Buchungen!A2:F
function buchungenAbgleichen(alt,umbenannt){
 const inApp=new Map(daten.map(d=>[d.id,d])),gesehen=new Set(),zeilen=[];
 for(let z of alt){
  const neuerName=umbenannt.find(u=>u[0]===z[2]);
  if(neuerName)z=z.with(2,neuerName[1]);
  let id=String(z[5]).trim();const t=ausZeile(z),d=inApp.get(id);
  if(id&&gesehen.has(id)&&t){id="";z=z.with(5,"");t.id="";} // kopierte Zeile: eigene Buchung
  if(d&&!gesehen.has(id)){
   if(t&&G.done[id]===stand(d)&&stand(t)!==stand(d)&&!neuerName)Object.assign(d,t); // nur in der Tabelle geändert
   else if(G.done[id]!==stand(d)&&(!t||stand(t)!==stand(d)))z=alsZeile(d);
  }
  else if(t&&t.datum<abJahresanfang()&&!altGeloescht().includes(id)){if(id)gesehen.add(id);zeilen.push(z);G.alt=true;continue;} // frühere Jahre stehen nur in der Tabelle
  else if(id&&G.done[id])continue; // in der App gelöscht
  else if(t){ // steht nur in der Tabelle: von einem anderen Gerät oder von Hand eingetragen
   if(!id){id=t.id=neueId();z=z.with(5,id);}
   daten.push(t);
  }
  if(id)gesehen.add(id);
  zeilen.push(z);
 }
 const fehlt=[...inApp.values()].filter(d=>!gesehen.has(d.id)),weg=new Set(fehlt.filter(d=>warAbgeglichen(d,umbenannt)));
 ungeklaert=new Set(loeschenErlaubt(weg)?[]:[...weg].map(d=>d.id));
 if(!ungeklaert.size)daten=daten.filter(d=>!weg.has(d));
 for(const d of fehlt)if(!weg.has(d))zeilen.push(alsZeile(d));
 // Nach Datum ordnen, gleiche Tage bleiben in ihrer Reihenfolge, Zeilen ohne Datum stehen unten
 const tag=z=>typeof z[0]==="number"?z[0]:Infinity;
 return zeilen.sort((x,y)=>tag(x)<tag(y)?-1:tag(x)>tag(y)?1:0);
}

// Google kann Diagramme für den Besitzer der Tabelle nicht sperren, am Handy verrutschen sie leicht beim Scrollen.
// Darum rückt jede Übertragung sie an ihren Platz zurück. Werte wie in vorlage.json, eigene Diagramme bleiben unberührt.
const DIAGRAMM_PLATZ={"Einnahmen und Ausgaben pro Monat":{columnIndex:1,widthPixels:610},"Verteilung der Ausgaben":{columnIndex:6,widthPixels:560}};
function diagrammeRuecken(diagramme){
 const an=[];
 for(const {chartId,position,spec} of diagramme){
  const platz=Object.hasOwn(DIAGRAMM_PLATZ,spec?.title)&&DIAGRAMM_PLATZ[spec.title],o=position?.overlayPosition;
  if(!platz||!o)continue;
  const {rowIndex=0,columnIndex=0}=o.anchorCell||{};
  if(rowIndex===9&&columnIndex===platz.columnIndex&&!o.offsetXPixels&&!o.offsetYPixels&&o.widthPixels===platz.widthPixels&&o.heightPixels===340)continue;
  an.push({updateEmbeddedObjectPosition:{objectId:chartId,fields:"*",newPosition:{overlayPosition:{anchorCell:{sheetId:DASHBOARD,rowIndex:9,columnIndex:platz.columnIndex},offsetXPixels:0,offsetYPixels:0,widthPixels:platz.widthPixels,heightPixels:340}}}});
 }
 return an;
}

// --- Übertragen ---
async function abgleichen(){
 await tabelleFinden();
 let b=await blaetter();
 if(!b.has(BUCHUNGEN)&&!b.has(EINSTELLUNGEN)){await vorlageEinrichten(b);G.done={};G.kat={};merken();b=await blaetter();}
 if(!b.has(BUCHUNGEN)||!b.has(EINSTELLUNGEN))throw fehler("google","In der Tabelle fehlt das Blatt „Buchungen“ oder „Einstellungen“");
 // Diagramme erst in einem eigenen Schritt: Zusammen mit neuen Zellen angelegt, verlieren sie bei Google Farben und Achsentitel
 if(!G.fertig&&b.has(DASHBOARD)){
  if(!b.get(DASHBOARD).diagramme.length)await umbauen((await vorlage()).diagramme);
  G.fertig=true;merken();
 }
 const name=id=>"'"+b.get(id).title.replaceAll("'","''")+"'!";
 const bereiche=[name(EINSTELLUNGEN)+"B6:D105",name(BUCHUNGEN)+"A2:F"];
 const r=await api("GET",SHEETS+G.datei+"/values:batchGet?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER&"+bereiche.map(x=>"ranges="+encodeURIComponent(x)).join("&"));
 const [katAlt,buchAlt]=r.valueRanges.map(v=>v.values||[]);
 const auffuellen=(z,n)=>Array.from({length:n},(_,i)=>z[i]??"");
 const alt=buchAlt.map(z=>auffuellen(z,6));while(alt.length&&alt.at(-1).every(w=>w===""))alt.pop();

 // Ab hier bis zum Absenden ohne Pause, damit keine Eingabe dazwischenkommt
 const {inhalt,umbenannt}=kategorienAbgleichen(katAlt,alt);
 const neu=buchungenAbgleichen(alt,umbenannt),an=[];
 katSichern();sichern();gruppenAuswahl($("kat"),$("kat").value);anzeigen();
 const gleich=(x,y)=>JSON.stringify(x)===JSON.stringify(y);
 if(!gleich(inhalt,Array.from({length:KAT_PLATZ},(_,i)=>auffuellen(katAlt[i]||[],3))))an.push(zellen(EINSTELLUNGEN,5,1,inhalt));
 const laenge=Math.max(alt.length,neu.length),leer=auffuellen([],6),platz=b.get(BUCHUNGEN).gridProperties.rowCount;
 if(laenge+1>platz)an.push({appendDimension:{sheetId:BUCHUNGEN,dimension:"ROWS",length:laenge+1-platz+1000}});
 for(let i=0;i<laenge;i++){
  if(gleich(alt[i]||leer,neu[i]||leer))continue;
  const von=i;while(i<laenge&&!gleich(alt[i]||leer,neu[i]||leer))i++;
  an.push(zellen(BUCHUNGEN,von+1,0,Array.from({length:i-von},(_,n)=>neu[von+n]||leer)));
 }
 // Bis 12.4 stand das Jahr in der Lasche und war nach dem Umschalten in der Tabelle falsch. Es steht schon in der Überschrift des Blatts.
 const titel="Monatsbudget";
 if(/^Monatsbudget \d{4}$/.test(b.get(BUDGET)?.title)&&![...b.values()].some(s=>s.title.toLowerCase()===titel.toLowerCase()))an.push({updateSheetProperties:{properties:{sheetId:BUDGET,title:titel},fields:"title"}});
 an.push(...diagrammeRuecken(b.get(DASHBOARD)?.diagramme||[]));
 const done=Object.fromEntries(daten.map(d=>[d.id,stand(d)]));
 const kat=Object.fromEntries(kategorien.map(({id,name,gruppe,aktiv})=>[id,{name,gruppe,aktiv}]));
 if(an.length){
  await umbauen(an);
  // Nur merken, was wirklich angekommen ist: Überträgt ein zweites Gerät gleichzeitig, kann es eine Zeile überschreiben
  const da=await api("GET",SHEETS+G.datei+"/values/"+encodeURIComponent(name(BUCHUNGEN)+"F2:F"));
  const ids=new Set((da.values||[]).map(z=>String(z[0]??"").trim()));
  for(const id of Object.keys(done))if(!ids.has(id)&&!ungeklaert.has(id))delete done[id];
 }
 G.done=done;G.kat=kat;G.loeschen=!ungeklaert.size;localStorage.removeItem("hb_altGeloescht");
 // Die App behält nur das laufende und das vorige Jahr. Ältere Buchungen nimmt sie erst heraus, wenn sie nachweislich so in der
 // Tabelle stehen. Reihenfolge wichtig: Fehlte die Buchung vor ihrem Eintrag in G.done, gälte sie als gelöscht.
 const weg=new Set(daten.filter(d=>d.datum<abJahresanfang()&&G.done[d.id]===stand(d)&&!ungeklaert.has(d.id)));
 if(weg.size){for(const d of weg)delete G.done[d.id];G.alt=true;}
 merken();
 if(weg.size){saldoAltMerken([...weg]);daten=daten.filter(d=>!weg.has(d));sichern();anzeigen();}
}
async function uebertragen(){
 if(laeuft){nochmal=true;return;}
 laeuft=true;const nr=abgemeldet;let f;
 try{do{nochmal=false;melden("Wird in deine Google-Tabelle übertragen …");await abgleichen();await kontoAbgleichen();}while(nochmal&&nr===abgemeldet);}
 catch(e){f=e;if(!e.code)console.error(e);}
 laeuft=false;zeigen(f);
 if(!f&&G.an&&ungeklaert.size)ungeklaertFragen();
}
// Lädt eine Datei samt Angaben hoch: mit id wird der Inhalt ausgetauscht, sonst entsteht eine neue
async function hochladen(id,angaben,inhalt){
 const grenze="haushaltsbuch"+neueId();
 const alles=new Blob(["--"+grenze+"\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n"+JSON.stringify(angaben)+"\r\n--"+grenze+"\r\nContent-Type: "+angaben.mimeType+"\r\n\r\n",inhalt,"\r\n--"+grenze+"--"],{type:"multipart/related; boundary="+grenze});
 return (await api(id?"PATCH":"POST",DRIVE.replace("/drive/","/upload/drive/")+(id?"/"+id:"")+"?uploadType=multipart&fields=id",alles)).id;
}
// --- Kontostand auf allen Geräten ---
// Liegt in einer eigenen Datei, nie in der Tabelle. Läuft nach abgleichen(), dann sind die Buchungen beider Geräte schon gleich.
// Die neueste Eingabe gilt. Bei gleicher Eingabe zählt, wer die Buchungen früherer Jahre schon weiter zusammengerechnet hat (altBis).
async function kontoAbgleichen(){
 const suche="trashed=false and appProperties has { key='haushaltsbuch' and value='kontostand' }";
 const neuer=(a,b)=>a.zeit-b.zeit||a.altBis-b.altBis,hier=()=>({zeit:kontoZeit,altBis:konto?.altBis||0});
 const [da]=((await api("GET",DRIVE+"?orderBy=createdTime&fields=files(id,appProperties)&q="+encodeURIComponent(suche))).files||[])
  .map(f=>({id:f.id,zeit:+f.appProperties?.zeit||0,altBis:+f.appProperties?.altBis||0})).filter(f=>f.zeit).sort((a,b)=>neuer(b,a));
 if(da&&neuer(da,hier())>0){
  const k=await api("GET",DRIVE+"/"+da.id+"?alt=media");
  if(neuer(da,hier())>0){konto=k;kontoZeit=da.zeit;kontoSichern();standZeigen();return;} // sonst inzwischen hier neu eingetragen
 }
 const jetzt=hier();
 if(!jetzt.zeit||da&&neuer(jetzt,da)<=0)return;
 const angaben={mimeType:"application/json",appProperties:{haushaltsbuch:"kontostand",zeit:String(jetzt.zeit),altBis:String(jetzt.altBis)},...(!da&&{name:"Haushaltsbuch Kontostand.json"})};
 await hochladen(da?.id,angaben,JSON.stringify(konto));
}
// --- Anleitung ---
// Legt die PDF in „Meine Ablage“ ab, höchstens einmal je Konto. Nach einem Update der App tauscht sie den Inhalt der vorhandenen Datei aus.
async function anleitungAblegen(){
 const suche="trashed=false and appProperties has { key='haushaltsbuch' and value='anleitung' }";
 const [da]=(await api("GET",DRIVE+"?orderBy=createdTime&fields=files(id,appProperties)&q="+encodeURIComponent(suche))).files;
 if(da&&+da.appProperties.version>=VERSION)return da.id;
 const pdf=await fetch(ANLEITUNG,{cache:"no-cache"}).then(a=>{if(!a.ok)throw fehler("netz");return a.blob();},()=>{throw fehler("netz");});
 const angaben={mimeType:"application/pdf",appProperties:{haushaltsbuch:"anleitung",version:String(VERSION)},...(!da&&{name:"Haushaltsbuch Bedienungsanleitung.pdf"})};
 return hochladen(da?.id,angaben,pdf);
}
const anleitungDirekt=anleitungOeffnen;
anleitungOeffnen=()=>{
 if(!G.an){anleitungDirekt();return;}
 $("anlText").textContent="Einen Moment, die Anleitung wird in deinem Google Drive gesucht …";$("anlLink").hidden=true;$("anlDialog").showModal();
 $("anleitung").disabled=true;
 const fertig=(text,ziel)=>{$("anlText").textContent=text;$("anlLink").href=ziel;$("anlLink").hidden=false;$("anleitung").disabled=false;};
 anmelden().then(anleitungAblegen).then(id=>{
  const ziel="https://drive.google.com/file/d/"+encodeURIComponent(id)+"/view";
  fertig("Die Anleitung liegt als „Haushaltsbuch Bedienungsanleitung“ in deinem Google Drive.",ziel);
  // Gleich öffnen. Lässt der Browser das nicht zu (etwa nach dem Google-Fenster), bleibt der Knopf im Fenster.
  if(!$("anlDialog").open)return;
  const w=window.open(ziel,"_blank");if(w){w.opener=null;$("anlDialog").close();}
 }).catch(e=>{
  if(!e.code)console.error(e);
  fertig((GRUND[e.code]||"Google meldet einen Fehler"+(e.message?" ("+e.message+")":"")+".")+" Du kannst die Anleitung trotzdem hier öffnen.",ANLEITUNG);
 });
};
googleAbgleich=()=>{if(G.an)anmelden().then(uebertragen).catch(zeigen);};

// --- Anzeige ---
const melden=t=>{$("gText").textContent=t;$("gText").classList.toggle("ok",t.startsWith("✓"));};
const GRUND={bibliothek:"Google ist noch nicht geladen. Bitte gleich noch einmal antippen.",
 popup:"Der Browser hat das Google-Fenster blockiert. Bitte Pop-ups für diese Seite erlauben.",
 abgelehnt:"Die Google-Anmeldung wurde abgebrochen.",
 recht:"Ohne das Häkchen für Google Drive kann die App keine Tabelle anlegen. Bitte noch einmal anmelden und das Häkchen setzen.",
 abgelaufen:"Die Anmeldung ist abgelaufen. Bitte „Jetzt übertragen“ antippen.",
 netz:"Keine Verbindung zu Google."};
function offen(){
 const da=new Set(daten.map(d=>d.id));
 return daten.filter(d=>G.done[d.id]!==stand(d)).length+Object.keys(G.done).filter(id=>!da.has(id)).length;
}
function zeigen(e){
 $("gKarte").hidden=false;$("gAn").hidden=G.an;$("gJetzt").hidden=$("gAus").hidden=!G.an;
 $("gLink").hidden=!(G.an&&G.datei);if(G.datei)$("gLink").href="https://docs.google.com/spreadsheets/d/"+encodeURIComponent(G.datei)+"/edit";
 $("altHinweis").hidden=!(G.an&&G.alt);$("altHinweis").textContent="Buchungen vor "+abJahresanfang().slice(0,4)+" stehen nur noch in deiner Google-Tabelle.";
 const grund=e?(GRUND[e.code]||"Google meldet einen Fehler"+(e.message?" ("+e.message+")":"")+".")+" ":"";
 if(!G.an){melden(grund+"Deine Buchungen liegen nur auf diesem Gerät. Melde dich mit Google an, dann stehen sie automatisch auch in einer Tabelle in deinem eigenen Google Drive.");return;}
 const n=offen();
 melden(grund||n?grund+(n?n+(n===1?" Änderung ist":" Änderungen sind")+" noch nicht in der Google-Tabelle.":""):"✓ Alles ist in deiner Google-Tabelle"+(G.mail?" ("+G.mail+")":"")+".");
}
$("gAn").onclick=()=>{bibliothek();$("gDialog").showModal();}; // erst jetzt laden: Wer Google nicht nutzt, hat keinen Kontakt zu Google
$("gWeiter").onclick=()=>{
 $("gDialog").close();
 anmelden().then(async()=>{
  melden("Angemeldet, einen Moment …");
  const mail=(await api("GET","https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)")).user.emailAddress||"";
  if(G.mail&&G.mail!==mail)Object.assign(G,{datei:"",done:{},kat:{},alt:false}); // anderes Konto, andere Tabelle
  G.mail=mail;G.an=true;merken();
  await uebertragen();
 }).catch(zeigen);
};
$("gJetzt").onclick=googleAbgleich;
$("gAus").onclick=async()=>{
 if(!await fragen("Von Google abmelden?","Neue Buchungen bleiben dann nur auf diesem Gerät. Die Tabelle und die Buchungen in der App bleiben erhalten.","Abmelden","Abbrechen"))return;
 // Tabelle und Stand bleiben gemerkt, damit beim nächsten Anmelden auch zwischenzeitliche Löschungen ankommen
 token=null;abgemeldet++;G.an=false;merken();zeigen();
};
if(G.an)bibliothek();
zeigen();
})();
