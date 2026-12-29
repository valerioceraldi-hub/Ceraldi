# Centralina notifiche: storia delle modifiche

CENTRALINA NOTIFICHE — Ceraldi (20/09/2026, aggiornata 23/09, 26/09, 06/10, 07/10, 20/10, 05/11, 30/11, 05/12 e 18/12/2026)

Un solo punto da cui esce OGNI avviso delle app Ceraldi. Scrive la
notifica nella tabella `notifiche` e prova a consegnarla con push web
(VAPID) e Telegram (token dalla cassaforte `app_segreti`).
Regole di sicurezza, chiamate di sistema (x-sistema-secret), modo
compatibile di Presenze {bot,payload}, push prima di Telegram ("una sola
notifica"): invariati rispetto alla versione del 23/09.

NOVITÀ 26/09 (Presenze 2.2 — RICEVUTA DI CONSEGNA): ogni messaggio del
blocco 1-bis destinato a un profilo di Presenze viene scritto nel REGISTRO
LEGALE dal server: via usata (push o Telegram), esito, numero e data del
messaggio restituiti da Telegram, testo. Se il chiamante indica tabella e
riferimento (es. un avviso), la consegna compare nello stato "consegnato".

NOVITÀ 06/10 (solo la scelta del telefono/app a cui consegnare la push):
- Ordini e Richieste sono "gemelle": se la persona non ha attivato gli
avvisi nell'app giusta, si prova prima la gemella e solo dopo Fatture
e Presenze (prima una richiesta finiva subito in Fatture).
- Se la push arriva tramite un'altra app, il titolo dice da quale app
viene (es. "Ordini · Richiesta da …"), così non si confonde.

NOVITÀ 07/10 — PIANO B AFFIDABILE: prima Telegram partiva solo se
Apple/Google rifiutavano la push. Se la accettavano ma il telefono non
la mostrava (notifiche spente, app tolta dalla Home…) non arrivava
niente. Ora ogni push porta un codice "ack": il telefono (sw.js) lo
rimanda appena MOSTRA la notifica. Se entro il tempo di attesa non torna,
il controllo automatico (cron ogni minuto → azione "piano_b") manda il
messaggio Telegram che era stato messo da parte in `notifiche_attesa`.

NOVITÀ 20/10 (Valerio: "le notifiche degli ordini devono arrivare solo in
Ceraldi Ordini e, toccandole, aprire la sezione giusta"): le notifiche
dell'app Ordini si consegnano SOLO alle iscrizioni dell'app Ordini, mai
ripiegando su Richieste, Fatture o Presenze (da un'altra app il tocco non
può aprire Ordini). Chi non ha attivato gli avvisi in Ordini la ritrova
comunque in Ordini e, se previsto, riceve il Telegram di riserva.

NOVITÀ 05/11 — MAI PIÙ PUSH + TELEGRAM INSIEME. Il 05/11 alcuni hanno
ricevuto lo stesso avviso due volte. Cause trovate nei dati:
a) Android mette in pausa il telefono inattivo e le push a priorità
     "normale" arrivavano anche dopo ore → intanto era già partito Telegram.
     Ora le push partono a priorità ALTA (arrivano subito anche in pausa).
b) La push restava valida 24 ore: se arrivava dopo il Telegram di
     riserva, la persona le vedeva entrambe. Ora, quando esiste un Telegram
     di riserva, la push SCADE prima che il Telegram parta (PUSH_TTL_RISERVA):
     o arriva in tempo (e Telegram non parte), o non arriva più (e arriva
     solo Telegram). Le notifiche senza Telegram di riserva restano 24 ore.
c) Attesa portata da 2 a 3 minuti, per lasciare al telefono il tempo di
     confermare anche quando arrivano molti avvisi di fila.

NOVITÀ 06/11 — SEPARAZIONE TRA LE APP E FINE DEI DOPPIONI (4 correzioni):
1) GARA DI TEMPI (causa vera dei doppioni): la riga d'attesa su cui il
     telefono scrive "ho ricevuto" si creava DOPO aver spedito tutte le
     push. Un telefono veloce confermava prima che la riga esistesse, la
     conferma andava persa e dopo 3 minuti partiva anche Telegram. Ora la
     riga si crea PRIMA di spedire la push; se nessuna push viene
     consegnata la riga si toglie e Telegram parte subito.
2) Ogni avviso arriva SOLO tramite la sua app: niente più ripiego su
     un'altra app (un avviso di Fatture compariva dentro Presenze sui
     telefoni di chi aveva solo Presenze). Unica eccezione voluta:
     Richieste → Ordini (gemelle).
3) Telegram solo con un bot che appartiene all'app (BOT_PER_APP): Fatture
     non ha un bot suo e quindi non usa più il bot di Presenze. Inoltre la
     chat Telegram deve essere di un destinatario autorizzato.
4) Gli avvisi "per admin" arrivano solo agli admin che hanno il permesso
     su QUELL'app (campo permessi di ceraldi_accessi), non a tutti gli admin.

NOVITÀ 30/11 — DOPPIONI ANCORA PRESENTI (Valerio: "troppe notifiche doppie
sia su app che su Telegram"). Cause trovate nei dati dal 23/11:
a) la conferma del telefono a volte arriva tardi (anche dopo un'ora) o non
     arriva mai, anche se la notifica è comparsa: dopo 3 minuti partiva
     Telegram e la persona riceveva tutti e due (19 casi certi su 69).
b) l'app chiamava due volte la centralina per lo stesso avviso (doppio
     tocco su "Invia cedolini" il 25/11): due notifiche identiche.
c) il Telegram di riserva partiva anche per una richiesta già annullata.
Correzioni:
1) IMPRONTA: lo stesso avviso alla stessa persona entro 60 secondi si
     scarta (funzione notifiche_impronta_nuova, tabella notifiche_impronte).
2) TELEGRAM DI RISERVA SOLO A CHI NE HA BISOGNO: chi ha confermato almeno
     una delle ultime 3 notifiche di quell'app riceve SOLO la push (valida 24
     ore, nessun Telegram dopo 3 minuti). Chi ne ha 3 di fila senza conferma
     torna ad avere il Telegram di riserva, finché il telefono non conferma
     di nuovo. Chi non ha le notifiche attive riceve Telegram subito, come
     prima. Eccezione voluta: le timbrature mancanti hanno SEMPRE il
     Telegram di riserva (SEMPRE_RISERVA).
     La riga d'attesa si crea comunque (colonna riserva = false): serve a
     sapere se il telefono conferma.
3) Prima di mandare un Telegram di riserva per una richiesta di Ordini si
     controlla che sia ancora da evadere: se annullata o già presa, non parte.
NOVITÀ 01/12 — SOLA MISURA, nessun cambio di comportamento: per ogni push
spedita a ogni iscrizione si annota in `notifiche_misure` quando è partita,
cosa ha risposto Apple/Google, quando il telefono l'ha ricevuta e se l'ha
mostrata (azione "ricevuta", chiamata da sw.js). Mai il testo del messaggio.
Se la misura non si può scrivere, la notifica parte comunque come prima.
     05/12: la stessa misura serve a riconoscere i telefoni che non ricevono più
     (iscrizione «morta» che Apple/Google accettano ma il telefono scarta): la
     funzione push_valuta_sospette() li segna e l'app li rinnova da sola.

NOVITÀ 19/12/2026 — UN TELEFONO, UNA APP e DATI RISERVATI FUORI DALLE NOTIFICHE:
1) l'app di un'iscrizione non cambia più da sola (trigger push_app_fissa nel database);
2) niente invii alle iscrizioni «sospette» se la persona ha un telefono buono o un Telegram
     di riserva: se ha solo quelle, Telegram parte subito invece che dopo 3-4 minuti;
3) malattie, note, importi e IBAN interi non escono più nelle notifiche di Presenze (soloIndispensabile);
4) chi non è admin scrive solo agli admin, a se stesso o al collega di un suo cambio turno (puoScrivereA);
     il bot admin scrive solo a chi è admin; il permesso «nessuno» vale come nessun permesso.

NOVITÀ 29/12/2026 — SE LA PUSH ARRIVA TARDI, IL TELEGRAM DOPPIO SPARISCE (solo Presenze):
Dati dal 22/12 al 29/12: 185 consegne, 117 solo push, 51 solo Telegram, 17 doppie. Nelle doppie il telefono
     ha mostrato la push dopo che il Telegram di riserva era già partito (da 4 minuti a molte ore dopo).
Scelta di Valerio: restano i due canali, ma il messaggio Telegram si cancella (togliTelegramDoppio) quando il
     telefono dice di aver MOSTRATO la push. Il telefono può comunque suonare due volte.
     In notifiche_attesa.esito: cancellato_il oppure cancellazione_errore.

PROVA DAL 29/12/2026 — AVVISO MOSTRATO DIRETTAMENTE DALL'IPHONE (solo Valerio, solo Presenze):
Dati: sul suo iPhone la push non confermata entro 3 minuti è il 7% se segue un'altra di meno di 5 minuti,
     il 45% dopo una pausa di 30-120 minuti. In almeno 8 casi su 14 (22-29/12) il telefono si era svegliato
     3-10 secondi dopo l'invio, ma il nostro servizio non ha confermato.
Formato «declarative web push» (iOS 18.4+): l'avviso lo mostra iOS anche se sw.js non parte. sw.js, se parte,
     conferma e basta (non mostra nulla). Il formato nuovo parte SOLO verso l'iscrizione che ha dichiarato di
     avere sw.js nuovo (notifiche_prove.pronta_iscrizione): quello vecchio mostrerebbe un avviso vuoto.
Registro: notifiche_diario (si aggiunge soltanto); lettura con la vista notifiche_prova_esiti.
     «VISTA» = toccata o trovata nel centro notifiche. Il Telegram di riserva resta e non si cancella durante la prova.
Per fermare la prova: update notifiche_prove set attiva = false.
Prima di estenderla: push_valuta_sospette giudica dalle conferme di sw.js, che col formato nuovo possono mancare.
