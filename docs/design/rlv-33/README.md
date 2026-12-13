# RLV-33: notificări push pentru frizeri și clienți (spec de design)

Status: **doar design, așteaptă aprobarea proprietarului.** Nimic din `dist/` nu s-a schimbat, nimic nu e împins sau publicat. Textele sunt în română; token-urile sunt cele din `dist/styles.css` / `DESIGN.md`. Toate datele din mockup-uri sunt sintetice.

Fișiere în `docs/design/rlv-33/`: `README.md` (acest document), `mockup-notifications.html` (toate cadrele: 390 px, 320 px, standalone, ecran de blocare, opțiuni de timp), `board.png` (captură întreagă a mockup-ului).

Stare actuală relevantă: `cont.html` are panoul „Următorul tuns” cu „Pune în calendar” și textul „Nu îți trimitem SMS-uri sau notificări”; `confidentialitate.html` are aceeași promisiune; `manifest.webmanifest` e deja `display: standalone` (condiția pentru push pe iPhone); emailurile pentru programări există deja (booking-mail) și **rămân neschimbate** ca rezervă.

## 1. Promptul „Activează notificările”
Regula de aur: **cererea de permisiune a browserului se face DOAR din handlerul unui tap pe butonul „Activează notificările”**. Niciodată la încărcarea paginii, după timp sau la prima vizită.

| Unde | Cine | Cum arată |
|---|---|---|
| Contul meu → panou „Notificări”, imediat sub „Următorul tuns” | client | panou `surface`, buton brass (singurul din ecran) |
| După o programare reușită (ecranul de confirmare din `programare.html`) | client | card discret „Vrei o reamintire pe telefon?”, buton **secondary** (brass rămâne la „Gata”) + „Nu, mulțumesc” (ascunde 30 zile, localStorage). Se ascunde dacă e deja abonat sau dispozitivul nu e compatibil |
| Recepție → Agenda, banner sus; setări în panou „Notificări” sub „Luna aceasta” | personal | banner cu buton brass; „Mai târziu” îl ascunde 7 zile |

Stări (aceeași componentă peste tot, `state`: nesuportat · neabonat · abonat · blocat):
- **Neabonat**: titlu, o frază, buton brass „Activează notificările”, notă „Telefonul te va întreba dacă ești de acord. Poți opri oricând de aici.”
- **Cerere în curs**: butonul `aria-busy`, dezactivat.
- **Acceptat**: starea „● Active pe acest telefon” + comutatoarele (§2). Mesaj ok scurt: „Gata, notificările sunt active.” (`role=status`).
- **Refuzat / blocat** (`Notification.permission === 'denied'`, sau închis dialogul de două ori): **nu mai apelăm cererea** (browserul oricum nu o mai arată). Notice: „Ai refuzat notificările pentru Aristocut, așa că nu le mai putem cere de aici. Le poți porni tu din setările telefonului.” + 3 pași (iPhone: Setări → Notificări → Aristocut; Android/Chrome: lângă adresă → Permisiuni) + buton secondary „Verifică din nou”. Fără buton brass.
- **Dialog închis fără alegere** (`default` după cerere): revine la „Neabonat”, fără mesaj de eroare.

## 2. Setări per persoană
Comutatoare (role=`switch`, `aria-checked`), un rând = etichetă + rând de ajutor + comutator; întreg rândul e țintă ≥ 56 px.
- **Client** (Contul meu): Confirmare programare · Reamintire · Următorul tuns. Implicit după activare: confirmare **pornită**, reamintire **pornită**, „Următorul tuns” **oprit** (e un acord separat; clientul îl pornește explicit). Buton secundar „Trimite o notificare de probă”.
- **Personal** (Recepție): Programare nouă · Anulare · Mutare. Implicit toate pornite. Primește doar programările **proprii** (frizerul asignat).
- **Alegerile sunt ale persoanei (în cont); abonamentul e al dispozitivului.** Dacă contul are alegeri dar dispozitivul nu e abonat (alt telefon, abonament șters/expirat): comutatoarele apar estompate (45 %, `aria-disabled`), notice neutru „Ai alegerile salvate în cont, dar acest telefon nu primește încă notificări.” și un buton brass „Activează pe acest telefon”. Comutatorul „tot oprit” nu șterge abonamentul; „Oprește notificările pe acest telefon” (link text în panou) îl șterge.

## 3. Dispozitive nesuportate (în același panou, fără buton de activare)
Detectare (în ordine): `'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window`. Dacă lipsesc:
- iOS/iPadOS în Safari, nu standalone (`navigator.standalone === false`, iOS ≥ 16.4): „Pe iPhone, notificările merg doar după ce adaugi Aristocut pe ecranul principal.” + 3 pași: **Partajează → Adaugă pe ecranul principal → deschide Aristocut de pe ecranul principal și activează din Contul meu.** „Ai nevoie de iOS 16.4 sau mai nou. Emailurile despre programare merg oricum.”
- iOS < 16.4 sau browser fără Push API: „Telefonul sau browserul acesta nu poate primi notificări de la site (pe iPhone, e nevoie de iOS 16.4 sau mai nou).” + „Poți actualiza iPhone-ul din Setări → General → Actualizare software, sau poți deschide site-ul în Chrome pe Android. Până atunci, primești emailuri pentru fiecare programare.”
- Nu apare niciodată un prompt care ar eșua. Emailul rămâne canalul de rezervă în toate cazurile.

## 4. Texte notificări (titlu / corp) și destinația la atingere
Reguli: titlul = ce s-a întâmplat, corpul = când. **Fără nume, telefoane sau serviciu pe ecranul de blocare.** Sub 40 de caractere pe corp. Pictogramă: `icon-192.png` (insigna monocromă pentru Android: cerere către Ana, vezi §8). `tag` pe tip (+ id programare) ca să nu se aglomereze.

| Cine | Eveniment | Titlu | Corp | La atingere |
|---|---|---|---|---|
| Frizer | Programare nouă | Programare nouă | Marți, 15:30 | Recepție → Agenda zilei respective, programarea evidențiată |
| Frizer | Anulare | Programare anulată | Marți, 17:00 | Recepție → Agenda zilei respective |
| Frizer | Mutare | Programare mutată | Acum miercuri, 12:00 | Recepție → Agenda noii zile |
| Client | Confirmare | Programarea ta e confirmată | Joi, 17 dec., 15:30 · Aristocut | Contul meu → „Programările mele” (sau pagina de programare dacă lipsește secțiunea) |
| Client | Reamintire | Ne vedem în 2 ore | Azi la 15:30, Nițu Vasile 67 | Contul meu → programarea (cu Mută/Anulează) |
| Client | Următorul tuns | E vremea unui tuns? | Au trecut 4 săptămâni. Programează-te. | `programare.html` (un singur tap până la alegerea serviciului) |

Corpul „Detalii” (nume, serviciu) se vede doar după deschiderea aplicației, unde cere autentificare. Dacă utilizatorul nu e autentificat la atingere, mai întâi intră în cont, apoi ajunge pe destinație.

## 5. Momentul notificărilor: opțiuni pentru proprietar
Program salon actual: marți–sâmbătă 11:00–20:00. Ore de liniște: nicio notificare client înainte de 08:30 sau după 21:00 (ora București).

**Reamintire**
- **A · O singură, cu 2 h înainte** (recomandată): scurtă, aproape de moment, rar ignorată; confirmarea e deja în email cu calendar, deci 24 h aduce puțin în plus. La programări înainte de 10:30 se trimite la 08:30.
- **B · Dublă**: 24 h înainte (pentru orele de dimineață: la 18:00 ziua dinainte) + 2 h înainte. Utilă dacă vrem mai multe anulări la timp; dublează notificările.
- **C · Doar 24 h înainte**: mai puțin intruzivă, dar ușor de uitat până a doua zi.

**„Următorul tuns”** (pe baza `next_due` din club.js; doar pentru cine a pornit comutatorul)
- **A · În ziua estimată, la 10:00** (recomandată; se potrivește cu alerta .ics de 10:00 de azi). Dacă ziua e închisă → următoarea zi deschisă. **Maxim 1 pe ciclu**, plus o a doua după 7 zile doar dacă nu are nicio programare. Plafon dur: 2 în 30 de zile. Nu se trimite dacă are deja programare viitoare.
- **B · Cu 2 zile înainte, la 17:00**: aproape de momentul în care se planifică; o singură dată pe ciclu.
- **C · Doar la cerere**: clientul alege când vrea amintirea (ex. „peste 4 săptămâni”); nimic trimis din oficiu. Cea mai discretă.

**Recomandare:** reamintire A + „Următorul tuns” A, cu „Următorul tuns” oprit implicit.

## 6. Text propus pentru pagina de confidențialitate
Înlocuiește în „Ce date păstrăm”, rândul despre telefon: „**Telefonul**, doar dacă îl completezi. Nu îl verificăm și nu îți trimitem SMS-uri.” → rămâne (SMS tot nu trimitem). Adaugă un rând nou:
- **Abonamentul de notificări:** dacă pornești notificările, păstrăm un identificator tehnic al telefonului tău (generat de browser) și alegerile tale (ce notificări vrei). Nu păstrăm conținutul notificărilor în afara programărilor din cont.

Înlocuiește propoziția: „Reminderul îl pui tu în calendarul telefonului; nu îți trimitem SMS-uri sau notificări.” cu:
> „Reminderul îl poți pune în calendarul telefonului. Dacă alegi tu, în Contul meu, primești și notificări pe telefon: confirmarea programării, o reamintire înainte de programare și, separat, o amintire când se apropie următorul tuns. Notificările nu conțin numele sau telefonul tău, nu fac reclamă și le poți opri oricând din Contul meu sau din setările telefonului. Nu trimitem SMS-uri.”

Pentru personal (Recepție), nota de personal: „Frizerii care pornesc notificările primesc pe telefon anunțuri despre programările lor (nouă, anulată, mutată), fără numele clientului pe ecranul de blocare.”
Și în `cont.html`, `data-next-note`: „În ziua aceea primești o alertă la 10:00, din calendarul telefonului. Dacă ai pornit notificările, primești și una de la noi.”
La ștergerea contului: abonamentele se șterg odată cu contul (de menționat în „Cum le ștergi”). Notă: noul text necesită validare juridică; rămâne `todo` pentru proprietar.

## 7. Accesibilitate
- Țintă ≥ 44 px peste tot: rândul de setare 64 px, comutator cu zonă de atingere 56×56, butoane 48–56 px, „Nu, mulțumesc” 44 px.
- Comutatoare: `role="switch"` + `aria-checked`, etichetate prin `aria-labelledby` către titlul rândului; ajutorul în `aria-describedby`. Starea nu e doar culoare (poziția butonului + contur diferit + text „Active/Neactivate pe acest telefon”).
- Focus: inelul brass de 3 px (`:focus-visible`); după „Activează” focusul merge la titlul stării noi; după refuz, la notice. Mesajele de stare `role=status`/`aria-live=polite`.
- Contrast: textul pe `surface` ≥ 4,5:1 (`muted` 10,3:1, `quiet` 5,0:1 pe surface); comutatorul activ `cream` pe `olive` și neactiv `quiet` pe `deep` ≥ 3:1 (regula UI). Notice cu punct colorat, text necolorat (ca în DESIGN.md).
- 320 px fără scroll orizontal; text care se rupe pe 2 rânduri, comutatorul nu se micșorează. Respectă `prefers-reduced-motion`; nu adăugăm animații.
- Instrucțiunile din §3 sunt listă numerotată reală (`ol`), nu imagini.

## 8. Rămas deschis / pentru proprietar
1. Alegerea momentelor din §5 (reamintire și „Următorul tuns”).
2. Aprobarea textului de confidențialitate din §6 (validare juridică).
3. Insigna monocromă a notificării (Android) și pictograma mică: de cerut Anei; până atunci se folosește `icon-192.png`.
4. Implementarea (service worker, abonamente, trimitere) NU e începută și va avea nevoie de task de inginerie separat.

## 9. Decizia proprietarului (13 dec. 2026)
Design **aprobat** de proprietar în RLV-34, fără modificări.
- Reamintire: **A · o singură, cu 2 h înainte** (la programări înainte de 10:30: la 08:30).
- „Următorul tuns”: **B · cu 2 zile înainte, la 17:00**, o singură dată pe ciclu (nu varianta recomandată A). Rămâne oprit implicit; nu se trimite dacă există deja programare viitoare; ore de liniște 08:30–21:00.
- Textul de confidențialitate din §6 rămâne de validat juridic înainte de publicare.
- Implementarea necesită un task de inginerie separat; nu a fost începută.
