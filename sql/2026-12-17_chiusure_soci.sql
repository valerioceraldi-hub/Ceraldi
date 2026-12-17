-- Presenze v85 — Chiusure soci (17/12/2026)
-- Un giorno chiude un socio, il giorno dopo l'altro, senza fine. La rotazione si CALCOLA (nessuna riga per giorno):
-- in tabella ci sono solo i cambi e le ferie. Si scrive solo tramite le funzioni qui sotto, mai direttamente.
-- La riga di presenze_soci_rotazione (chi sono i due soci e da quale giorno si parte) si inserisce a parte.

create table if not exists public.presenze_soci_rotazione (
  id smallint primary key default 1 check (id = 1),
  primo_id uuid not null references public.presenze_profili(id),
  secondo_id uuid not null references public.presenze_profili(id),
  dal date not null,                                  -- giorno in cui chiude il primo
  ora_avviso time not null default '08:00',           -- ora italiana
  ultimo_avviso date,
  check (primo_id <> secondo_id)
);
create table if not exists public.presenze_soci_cambi (
  id uuid primary key default gen_random_uuid(),
  tipo text not null check (tipo in ('cambio','ferie')),
  richiedente_id uuid not null references public.presenze_profili(id),
  dal date not null,
  al date not null,
  recupero date,                                      -- solo cambio: giorno che il richiedente fa al posto dell'altro
  nota text check (char_length(nota) <= 200),
  stato text not null default 'in_attesa' check (stato in ('in_attesa','approvata','rifiutata','annullata')),
  creato_il timestamptz not null default now(),
  risposto_il timestamptz,
  risposto_da uuid references public.presenze_profili(id),
  annullato_il timestamptz,
  check (al >= dal),
  check (tipo = 'ferie' or al = dal),
  check (tipo = 'cambio' or recupero is null),
  check (recupero is null or recupero <> dal)
);
create index if not exists presenze_soci_cambi_stato on public.presenze_soci_cambi (stato, al);

alter table public.presenze_soci_rotazione enable row level security;
alter table public.presenze_soci_cambi enable row level security;
drop policy if exists soci_rotazione_legge on public.presenze_soci_rotazione;
create policy soci_rotazione_legge on public.presenze_soci_rotazione for select to authenticated using (public.presenze_is_admin());
drop policy if exists soci_cambi_legge on public.presenze_soci_cambi;
create policy soci_cambi_legge on public.presenze_soci_cambi for select to authenticated using (public.presenze_is_admin());
revoke all on public.presenze_soci_rotazione, public.presenze_soci_cambi from anon, authenticated;
grant select on public.presenze_soci_rotazione, public.presenze_soci_cambi to authenticated;

drop trigger if exists zz_registro on public.presenze_soci_cambi;
create trigger zz_registro after insert or update or delete on public.presenze_soci_cambi for each row execute function public.registro_trigger();

-- ── Chi chiude, giorno per giorno. L'ultimo cambio approvato vince. p_prova: richiesta non ancora approvata da simulare ──
create or replace function public.presenze_soci_giorni(p_dal date, p_al date, p_prova uuid default null)
returns table (giorno date, base_id uuid, chi_id uuid, motivo text, cambio_id uuid)
language plpgsql stable security definer set search_path to 'public' as $f$
declare r public.presenze_soci_rotazione; c record; g date; altro uuid;
begin
  select * into r from public.presenze_soci_rotazione where id = 1;
  if not found then return; end if;
  for g in select generate_series(greatest(p_dal, r.dal), p_al, interval '1 day')::date loop
    giorno := g; base_id := case when (g - r.dal) % 2 = 0 then r.primo_id else r.secondo_id end;
    chi_id := base_id; motivo := null; cambio_id := null;
    for c in select * from public.presenze_soci_cambi k
             where (k.stato = 'approvata' or k.id = p_prova) and (g between k.dal and k.al or k.recupero = g)
             order by (k.id = p_prova), k.risposto_il, k.creato_il loop
      altro := case when c.richiedente_id = r.primo_id then r.secondo_id else r.primo_id end;
      chi_id := case when c.recupero = g then c.richiedente_id else altro end;
      motivo := c.tipo; cambio_id := c.id;
    end loop;
    if chi_id = base_id and motivo = 'cambio' then motivo := null; cambio_id := null; end if; -- tornato com'era
    return next;
  end loop;
end $f$;

create or replace function public.presenze_soci_nome(p_id uuid, p_per uuid)
returns text language sql stable security definer set search_path to 'public' as $f$
  select case when p_id = p_per then 'TU' else (select initcap(lower(split_part(btrim(nome), ' ', 1))) from public.presenze_profili where id = p_id) end
$f$;
create or replace function public.presenze_soci_data(p date, p_mese boolean default true)
returns text language sql immutable set search_path to 'public' as $f$
  select (array['dom','lun','mar','mer','gio','ven','sab'])[extract(dow from p)::int + 1] || ' ' || extract(day from p)::int
    || case when p_mese then ' ' || (array['gennaio','febbraio','marzo','aprile','maggio','giugno','luglio','agosto','settembre','ottobre','novembre','dicembre'])[extract(month from p)::int] else '' end
$f$;

-- ── Invio a un solo socio: push sul telefono, Telegram solo come riserva (stessa strada degli altri avvisi admin) ──
create or replace function public.presenze_soci_invia(p_a uuid, p_testo text, p_rif text default null)
returns void language plpgsql security definer set search_path to 'public','extensions' as $f$
declare chat text; anon text := 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InFhcXFwdHBwcm1mamxvbG9yZGFxIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzU4NDQ3MDgsImV4cCI6MjA5MTQyMDcwOH0.kTnxsNY3tua_ya4LCB8-vkVdQ1QBPGtLL7Gfg121d1o';
begin
  select telegram_chat_id::text into chat from public.presenze_profili where id = p_a and coalesce(attivo, true) and not coalesce(eliminato, false);
  if chat is null then
    insert into public.registro_anomalie (contesto, errore) values ('presenze_soci_invia', 'socio senza recapito per le notifiche'); return;
  end if;
  perform net.http_post(
    url := 'https://qaqqptpprmfjlolordaq.supabase.co/functions/v1/notifica',
    headers := jsonb_build_object('Content-Type','application/json','apikey',anon,'Authorization','Bearer '||anon,
      'x-sistema-secret', (select valore from public.app_segreti where chiave = 'sistema_secret')),
    body := jsonb_build_object('bot','admin','tipo','chiusure_soci','tabella','presenze_soci_cambi','rif',p_rif,
      'payload', jsonb_build_object('chat_id', chat, 'parse_mode','HTML','disable_web_page_preview', true,
        'text', p_testo || E'\n\n<a href="https://valerioceraldi-hub.github.io/Ceraldi/ceraldi_presenze.html#chiusure">➡️ Apri nell''app</a>')),
    timeout_milliseconds := 10000);
exception when others then
  begin insert into public.registro_anomalie (contesto, errore) values ('presenze_soci_invia', sqlerrm); exception when others then null; end;
end $f$;

-- ── Testo del mattino: si legge tutto sullo schermo bloccato (titolo + al massimo 4 righe) ──
create or replace function public.presenze_soci_testo(p_per uuid, p_oggi date)
returns text language plpgsql stable security definer set search_path to 'public' as $f$
declare r public.presenze_soci_rotazione; o record; d record; f record; t text; riga text := ''; righe text := ''; n int := 0; cambiati text[] := '{}'; uno text; chi_unico boolean;
begin
  select * into r from public.presenze_soci_rotazione where id = 1;
  select * into o from public.presenze_soci_giorni(p_oggi, p_oggi);
  if not found then return null; end if;
  t := '<b>' || case when o.chi_id <> o.base_id then '🟠' when o.chi_id = r.primo_id then '🔵' else '🟢' end
    || case when o.chi_id = p_per then ' STASERA CHIUDI TU' else ' Stasera chiude ' || public.presenze_soci_nome(o.chi_id, p_per) end || '</b>';
  -- riga in evidenza: ferie in corso o in arrivo, altrimenti i giorni cambiati
  select * into f from public.presenze_soci_cambi where stato = 'approvata' and tipo = 'ferie' and dal <= p_oggi + 6 and al >= p_oggi order by dal limit 1;
  for d in select * from public.presenze_soci_giorni(p_oggi, p_oggi + 6) where chi_id <> base_id loop
    cambiati := cambiati || case when d.giorno = p_oggi then 'oggi' else public.presenze_soci_data(d.giorno, false) end;
    uno := 'chiud' || case when d.chi_id = p_per then 'i TU' else 'e ' || public.presenze_soci_nome(d.chi_id, p_per) end
      || ', non ' || case when d.base_id = p_per then 'tu' else public.presenze_soci_nome(d.base_id, p_per) end;
  end loop;
  if f.id is not null then
    t := t || E'\n🌴 ' || case when f.richiedente_id = p_per then 'Sei in ferie' else public.presenze_soci_nome(f.richiedente_id, p_per) || ' in ferie' end
      || case when f.dal > p_oggi then ' da ' || public.presenze_soci_data(f.dal, false) else '' end
      || case when f.dal > p_oggi then ' a ' else ' fino a ' end || public.presenze_soci_data(f.al);
  elsif cardinality(cambiati) = 1 then t := t || E'\n🟠 CAMBIO: ' || cambiati[1] || ' ' || uno;
  elsif cardinality(cambiati) > 1 then t := t || E'\n🟠 CAMBIATI: ' || array_to_string(cambiati[1:cardinality(cambiati)-1], ', ') || ' e ' || cambiati[cardinality(cambiati)];
  end if;
  -- i prossimi 6 giorni, in ordine, due per riga
  select count(distinct chi_id) = 1 into chi_unico from public.presenze_soci_giorni(p_oggi + 1, p_oggi + 6);
  if chi_unico then
    select * into d from public.presenze_soci_giorni(p_oggi + 1, p_oggi + 1);
    return t || E'\nDa domani a ' || public.presenze_soci_data(p_oggi + 6, false) || ' chiud' || case when d.chi_id = p_per then 'i sempre TU' else 'e sempre ' || public.presenze_soci_nome(d.chi_id, p_per) end;
  end if;
  for d in select * from public.presenze_soci_giorni(p_oggi + 1, p_oggi + 6) order by giorno loop
    n := n + 1;
    riga := case when d.chi_id <> d.base_id then '🟠' when d.chi_id = r.primo_id then '🔵' else '🟢' end
      || ' ' || initcap(public.presenze_soci_data(d.giorno, false)) || ' ' || public.presenze_soci_nome(d.chi_id, p_per);
    righe := righe || case when n % 2 = 1 then E'\n' else '   ' end || riga;
  end loop;
  return t || righe;
end $f$;

-- ── Cosa cambia fra due fotografie del calendario: fino a 2 giorni una riga ciascuno, oltre si raggruppano in una riga ──
create or replace function public.presenze_soci_differenze(p_prima jsonb, p_dal date, p_al date, p_per uuid, p_prova uuid default null)
returns text language plpgsql stable security definer set search_path to 'public' as $f$
declare d record; era uuid; righe text := ''; n int := 0; miei text[] := '{}'; suoi text[] := '{}'; nome text;
begin
  for d in select * from public.presenze_soci_giorni(p_dal, p_al, p_prova) order by giorno loop
    era := (p_prima->>d.giorno::text)::uuid;
    continue when era is null or era = d.chi_id;
    n := n + 1;
    righe := righe || E'\n🟠 ' || initcap(public.presenze_soci_data(d.giorno, false)) || ': chiud' || case when d.chi_id = p_per then 'i TU' else 'e ' || public.presenze_soci_nome(d.chi_id, p_per) end
      || ', non ' || case when era = p_per then 'tu' else public.presenze_soci_nome(era, p_per) end;
    if d.chi_id = p_per then miei := miei || public.presenze_soci_data(d.giorno, false);
    else suoi := suoi || public.presenze_soci_data(d.giorno, false); nome := public.presenze_soci_nome(d.chi_id, p_per); end if;
  end loop;
  if n <= 2 then return righe; end if;
  righe := '';
  if cardinality(miei) > 0 then righe := righe || E'\n🟠 Chiudi TU anche: ' || array_to_string(miei[1:8], ', ') || case when cardinality(miei) > 8 then ' e altri ' || (cardinality(miei) - 8) else '' end; end if;
  if cardinality(suoi) > 0 then righe := righe || E'\n🟠 ' || nome || ' chiude anche: ' || array_to_string(suoi[1:8], ', ') || case when cardinality(suoi) > 8 then ' e altri ' || (cardinality(suoi) - 8) else '' end; end if;
  return righe;
end $f$;
create or replace function public.presenze_soci_periodo(p_dal date, p_al date) returns text
language sql immutable set search_path to 'public' as $f$
  select case when p_dal = p_al then public.presenze_soci_data(p_dal)
    when date_trunc('month', p_dal) = date_trunc('month', p_al) then 'da ' || public.presenze_soci_data(p_dal, false) || ' a ' || public.presenze_soci_data(p_al)
    else 'da ' || public.presenze_soci_data(p_dal) || ' a ' || public.presenze_soci_data(p_al) end
$f$;
create or replace function public.presenze_soci_foto(p_dal date, p_al date) returns jsonb
language sql stable security definer set search_path to 'public' as $f$
  select coalesce(jsonb_object_agg(giorno::text, chi_id), '{}'::jsonb) from public.presenze_soci_giorni(p_dal, p_al)
$f$;

-- ═════ FUNZIONI CHIAMATE DALL'APP ═════
create or replace function public.presenze_soci_calendario(p_dal date, p_al date)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $f$
declare r public.presenze_soci_rotazione; oggi date := (now() at time zone 'Europe/Rome')::date;
begin
  if not public.presenze_is_admin() then raise exception 'Non autorizzato'; end if;
  if p_al - p_dal > 400 then raise exception 'Periodo troppo lungo'; end if;
  select * into r from public.presenze_soci_rotazione where id = 1;
  if not found then return null; end if;
  return jsonb_build_object('oggi', oggi, 'dal', r.dal,
    'soci', jsonb_build_array(jsonb_build_object('id', r.primo_id, 'nome', public.presenze_soci_nome(r.primo_id, null)),
                              jsonb_build_object('id', r.secondo_id, 'nome', public.presenze_soci_nome(r.secondo_id, null))),
    'giorni', (select coalesce(jsonb_agg(jsonb_build_object('g', giorno, 'chi', chi_id, 'base', base_id, 'm', motivo, 'c', cambio_id) order by giorno), '[]'::jsonb) from public.presenze_soci_giorni(p_dal, p_al)),
    'richieste', (select coalesce(jsonb_agg(to_jsonb(c) order by c.stato desc, c.dal), '[]'::jsonb) from public.presenze_soci_cambi c
      where (c.stato = 'in_attesa' and case when c.tipo = 'ferie' then c.al >= oggi else least(c.dal, coalesce(c.recupero, c.dal)) >= oggi end)
         or (c.stato = 'approvata' and greatest(c.al, coalesce(c.recupero, c.al)) >= oggi)));
end $f$;

create or replace function public.presenze_soci_chiedi(p_tipo text, p_dal date, p_al date default null, p_recupero date default null, p_nota text default null)
returns uuid language plpgsql security definer set search_path to 'public' as $f$
declare r public.presenze_soci_rotazione; io uuid := auth.uid(); altro uuid; oggi date := (now() at time zone 'Europe/Rome')::date; v_al date := coalesce(p_al, p_dal); v uuid; chi uuid; t text; nota text := nullif(btrim(left(p_nota, 200)), '');
begin
  if not public.presenze_is_admin() then raise exception 'Non autorizzato'; end if;
  select * into r from public.presenze_soci_rotazione where id = 1 for update; -- una richiesta alla volta
  if not found or io not in (r.primo_id, r.secondo_id) then raise exception 'Solo i due soci che si alternano possono chiedere un cambio'; end if;
  altro := case when io = r.primo_id then r.secondo_id else r.primo_id end;
  if p_tipo not in ('cambio','ferie') or p_dal is null then raise exception 'Scegli il giorno'; end if;
  if p_dal < oggi or coalesce(p_recupero, oggi) < oggi then raise exception 'Non puoi scegliere un giorno già passato'; end if;
  if v_al < p_dal then raise exception 'L''ultimo giorno viene prima del primo'; end if;
  if p_tipo = 'cambio' then v_al := p_dal; else p_recupero := null; end if;
  if v_al - p_dal > 90 or p_dal > oggi + 400 or coalesce(p_recupero, oggi) > oggi + 400 then raise exception 'Periodo troppo lungo o troppo lontano'; end if;
  if exists (select 1 from public.presenze_soci_cambi c where c.stato = 'in_attesa' and c.al >= oggi
      and (daterange(c.dal, c.al, '[]') && daterange(p_dal, v_al, '[]') or c.recupero between p_dal and v_al
        or p_recupero between c.dal and c.al or p_recupero = c.recupero)) then
    raise exception 'C''è già una richiesta in attesa per quei giorni'; end if;
  if p_tipo = 'ferie' then
    if exists (select 1 from public.presenze_soci_cambi c where c.stato = 'approvata' and c.tipo = 'ferie' and daterange(c.dal, c.al, '[]') && daterange(p_dal, v_al, '[]')) then
      raise exception 'In quei giorni ci sono già ferie approvate, tue o di %', public.presenze_soci_nome(altro, null); end if;
  else
    select chi_id into chi from public.presenze_soci_giorni(p_dal, p_dal);
    if chi is distinct from io then raise exception 'Quel giorno chiude già %', public.presenze_soci_nome(altro, null); end if;
    if exists (select 1 from public.presenze_soci_cambi c where c.stato = 'approvata' and c.tipo = 'ferie' and c.richiedente_id = altro and p_dal between c.dal and c.al) then
      raise exception 'Quel giorno % è in ferie', public.presenze_soci_nome(altro, null); end if;
    if p_recupero is not null then
      select chi_id into chi from public.presenze_soci_giorni(p_recupero, p_recupero);
      if chi is distinct from altro then raise exception 'Il giorno in cambio deve essere uno di quelli di %', public.presenze_soci_nome(altro, null); end if;
      if exists (select 1 from public.presenze_soci_cambi c where c.stato = 'approvata' and c.tipo = 'ferie' and c.richiedente_id = io and p_recupero between c.dal and c.al) then
        raise exception 'Nel giorno in cambio sei in ferie'; end if;
    end if;
  end if;
  insert into public.presenze_soci_cambi (tipo, richiedente_id, dal, al, recupero, nota) values (p_tipo, io, p_dal, v_al, p_recupero, nota) returning id into v;
  t := '<b>❓ ' || public.presenze_soci_nome(io, altro) || case when p_tipo = 'ferie' then ' chiede ferie' else ' ti chiede un cambio' end || '</b>';
  if p_tipo = 'ferie' then t := t || E'\n🌴 ' || public.presenze_soci_periodo(p_dal, v_al); end if;
  t := t || public.presenze_soci_differenze(public.presenze_soci_foto(least(p_dal, coalesce(p_recupero, p_dal)), greatest(v_al, coalesce(p_recupero, v_al))),
      least(p_dal, coalesce(p_recupero, p_dal)), greatest(v_al, coalesce(p_recupero, v_al)), altro, v);
  if nota is not null then t := t || E'\n💬 ' || replace(replace(replace(nota, '&', '&amp;'), '<', '&lt;'), '>', '&gt;'); end if;
  perform public.presenze_soci_invia(altro, t || E'\n👉 Tocca per rispondere', v::text);
  return v;
end $f$;

create or replace function public.presenze_soci_rispondi(p_id uuid, p_approva boolean)
returns text language plpgsql security definer set search_path to 'public' as $f$
declare r public.presenze_soci_rotazione; c public.presenze_soci_cambi; io uuid := auth.uid(); oggi date := (now() at time zone 'Europe/Rome')::date; foto jsonb; a date; b date; chi uuid; s uuid;
begin
  if not public.presenze_is_admin() then raise exception 'Non autorizzato'; end if;
  select * into r from public.presenze_soci_rotazione where id = 1 for update;
  select * into c from public.presenze_soci_cambi where id = p_id for update;
  if not found or io not in (r.primo_id, r.secondo_id) or io = c.richiedente_id then raise exception 'Può rispondere solo l''altro socio'; end if;
  if c.stato <> 'in_attesa' then raise exception 'Questa richiesta ha già avuto risposta'; end if;
  if not coalesce(p_approva, false) then
    update public.presenze_soci_cambi set stato = 'rifiutata', risposto_il = clock_timestamp(), risposto_da = io where id = p_id;
    perform public.presenze_soci_invia(c.richiedente_id, '<b>❌ ' || public.presenze_soci_nome(io, c.richiedente_id) || E' ha detto no</b>\n'
      || case when c.tipo = 'ferie' then 'Ferie ' || public.presenze_soci_periodo(c.dal, c.al) else 'Cambio di ' || public.presenze_soci_data(c.dal) end
      || E'\nLe chiusure restano come prima.', p_id::text);
    return 'rifiutata';
  end if;
  if c.tipo = 'cambio' then
    if least(c.dal, coalesce(c.recupero, c.dal)) < oggi then raise exception 'Uno dei giorni è già passato: serve una nuova richiesta'; end if;
    select chi_id into chi from public.presenze_soci_giorni(c.dal, c.dal);
    if chi is distinct from c.richiedente_id then raise exception 'Nel frattempo le chiusure sono cambiate: serve una nuova richiesta'; end if;
    if c.recupero is not null then
      select chi_id into chi from public.presenze_soci_giorni(c.recupero, c.recupero);
      if chi is distinct from io then raise exception 'Nel frattempo le chiusure sono cambiate: serve una nuova richiesta'; end if;
    end if;
  else
    if c.al < oggi then raise exception 'Quei giorni sono già passati'; end if;
    c.dal := greatest(c.dal, oggi);
    if exists (select 1 from public.presenze_soci_cambi k where k.stato = 'approvata' and k.tipo = 'ferie' and daterange(k.dal, k.al, '[]') && daterange(c.dal, c.al, '[]')) then
      raise exception 'In quei giorni ci sono già ferie approvate'; end if;
  end if;
  a := least(c.dal, coalesce(c.recupero, c.dal)); b := greatest(c.al, coalesce(c.recupero, c.al));
  foto := public.presenze_soci_foto(a, b);
  update public.presenze_soci_cambi set stato = 'approvata', dal = c.dal, risposto_il = clock_timestamp(), risposto_da = io where id = p_id;
  foreach s in array array[r.primo_id, r.secondo_id] loop
    perform public.presenze_soci_invia(s, case when c.tipo = 'ferie' then '<b>🌴 ' || case when s = c.richiedente_id then 'Le tue ferie sono approvate' else 'Ferie di ' || public.presenze_soci_nome(c.richiedente_id, s) || ' approvate' end || E'</b>\n' || public.presenze_soci_periodo(c.dal, c.al)
      else '<b>🟠 Chiusure cambiate</b>' end || public.presenze_soci_differenze(foto, a, b, s), p_id::text);
  end loop;
  return 'approvata';
end $f$;

-- Ritira una richiesta in attesa, oppure annulla le proprie ferie (se già iniziate: finiscono oggi)
create or replace function public.presenze_soci_annulla(p_id uuid)
returns text language plpgsql security definer set search_path to 'public' as $f$
declare r public.presenze_soci_rotazione; c public.presenze_soci_cambi; io uuid := auth.uid(); altro uuid; oggi date := (now() at time zone 'Europe/Rome')::date; foto jsonb; s uuid; da date;
begin
  if not public.presenze_is_admin() then raise exception 'Non autorizzato'; end if;
  select * into r from public.presenze_soci_rotazione where id = 1 for update;
  select * into c from public.presenze_soci_cambi where id = p_id for update;
  if not found or io <> c.richiedente_id then raise exception 'Può annullare solo chi ha fatto la richiesta'; end if;
  altro := case when io = r.primo_id then r.secondo_id else r.primo_id end;
  if c.stato = 'in_attesa' then
    update public.presenze_soci_cambi set stato = 'annullata', annullato_il = now() where id = p_id;
    perform public.presenze_soci_invia(altro, '<b>↩️ ' || public.presenze_soci_nome(io, altro) || E' ha ritirato la richiesta</b>\n' || case when c.tipo = 'ferie' then 'Ferie ' || public.presenze_soci_periodo(c.dal, c.al) else 'Cambio di ' || public.presenze_soci_data(c.dal) end || E'\nLe chiusure restano come prima.', p_id::text);
    return 'ritirata';
  end if;
  if c.stato <> 'approvata' or c.tipo <> 'ferie' then raise exception 'Un cambio già approvato si modifica chiedendone un altro'; end if;
  if c.al <= oggi then raise exception 'Queste ferie sono già finite'; end if;
  da := greatest(c.dal, oggi + 1); foto := public.presenze_soci_foto(da, c.al);
  if c.dal > oggi then update public.presenze_soci_cambi set stato = 'annullata', annullato_il = now() where id = p_id;
  else update public.presenze_soci_cambi set al = oggi, annullato_il = now() where id = p_id; end if;
  foreach s in array array[r.primo_id, r.secondo_id] loop
    perform public.presenze_soci_invia(s, '<b>↩️ ' || case when s = io then 'Le tue ferie' else 'Ferie di ' || public.presenze_soci_nome(io, s) end || case when c.dal > oggi then ': annullate' else ': finiscono oggi' end || '</b>' || public.presenze_soci_differenze(foto, da, c.al, s), p_id::text);
  end loop;
  return 'annullata';
end $f$;

-- ── Avviso del mattino. Il pianificatore la chiama ogni 10 minuti fra le 6 e le 7:50 UTC: parte una volta sola, all'ora italiana (ora legale compresa) ──
create or replace function public.presenze_soci_avviso_mattina()
returns boolean language plpgsql security definer set search_path to 'public' as $f$
declare r public.presenze_soci_rotazione; ora timestamp := now() at time zone 'Europe/Rome'; s uuid;
begin
  update public.presenze_soci_rotazione set ultimo_avviso = ora::date
    where id = 1 and dal <= ora::date and ultimo_avviso is distinct from ora::date and ora::time >= ora_avviso and ora::time < ora_avviso + interval '55 minutes'
    returning * into r;
  if not found then return false; end if;
  foreach s in array array[r.primo_id, r.secondo_id] loop
    perform public.presenze_soci_invia(s, public.presenze_soci_testo(s, ora::date), ora::date::text);
  end loop;
  return true;
end $f$;

-- ── Permessi: di base Supabase apre ogni funzione a tutti, qui si chiude ──
revoke execute on function public.presenze_soci_giorni(date,date,uuid), public.presenze_soci_nome(uuid,uuid), public.presenze_soci_data(date,boolean),
  public.presenze_soci_invia(uuid,text,text), public.presenze_soci_testo(uuid,date), public.presenze_soci_differenze(jsonb,date,date,uuid,uuid),
  public.presenze_soci_foto(date,date), public.presenze_soci_periodo(date,date), public.presenze_soci_avviso_mattina() from public, anon, authenticated;
revoke execute on function public.presenze_soci_calendario(date,date), public.presenze_soci_chiedi(text,date,date,date,text),
  public.presenze_soci_rispondi(uuid,boolean), public.presenze_soci_annulla(uuid) from public, anon;
grant execute on function public.presenze_soci_calendario(date,date), public.presenze_soci_chiedi(text,date,date,date,text),
  public.presenze_soci_rispondi(uuid,boolean), public.presenze_soci_annulla(uuid) to authenticated;

select cron.schedule('presenze_chiusure_soci', '*/10 6,7 * * *', 'select public.presenze_soci_avviso_mattina()');
