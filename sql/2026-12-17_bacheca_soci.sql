-- Presenze v86 — Bacheca soci (17/12/2026)
-- Messaggi fra i due soci che si alternano alle chiusure ("sabato scendo più tardi"), con o senza giorno.
-- Li leggono SOLO i due soci: nessun altro admin. Per questo non c'è il trigger zz_registro
-- (il registro eventi lo leggono tutti gli admin): sono promemoria personali, non dati di lavoro.
-- Richiede sql/2026-12-17_chiusure_soci.sql

create table public.presenze_soci_avvisi (
  id uuid primary key default gen_random_uuid(),
  autore_id uuid not null references public.presenze_profili(id),
  giorno date,                                        -- null = senza data: resta finché l'autore non lo toglie
  testo text not null check (char_length(btrim(testo)) between 1 and 200),
  creato_il timestamptz not null default now(),
  tolto_il timestamptz
);
create index presenze_soci_avvisi_attivi on public.presenze_soci_avvisi (giorno) where tolto_il is null;

create or replace function public.presenze_soci_sono_io() returns boolean
language sql stable security definer set search_path to 'public' as $f$
  select public.presenze_is_admin() and exists (select 1 from public.presenze_soci_rotazione where id = 1 and auth.uid() in (primo_id, secondo_id))
$f$;
alter table public.presenze_soci_avvisi enable row level security;
create policy soci_avvisi_legge on public.presenze_soci_avvisi for select to authenticated using (public.presenze_soci_sono_io());
revoke all on public.presenze_soci_avvisi from anon, authenticated;
grant select on public.presenze_soci_avvisi to authenticated;

-- Testo su una riga sola e senza caratteri che la notifica leggerebbe come formattazione
create or replace function public.presenze_soci_html(p text) returns text
language sql immutable set search_path to 'public' as $f$
  select replace(replace(replace(btrim(regexp_replace(p, '\s+', ' ', 'g')), '&', '&amp;'), '<', '&lt;'), '>', '&gt;')
$f$;

create or replace function public.presenze_soci_scrivi(p_testo text, p_giorno date default null)
returns uuid language plpgsql security definer set search_path to 'public' as $f$
declare r public.presenze_soci_rotazione; io uuid := auth.uid(); altro uuid; oggi date := (now() at time zone 'Europe/Rome')::date; v_testo text := btrim(coalesce(p_testo, '')); v uuid;
begin
  if not public.presenze_soci_sono_io() then raise exception 'Solo i due soci possono scrivere in questa bacheca'; end if;
  if v_testo = '' then raise exception 'Scrivi il messaggio'; end if;
  if char_length(v_testo) > 200 then raise exception 'Messaggio troppo lungo: massimo 200 caratteri'; end if;
  if p_giorno < oggi then raise exception 'Non puoi scegliere un giorno già passato'; end if;
  if p_giorno > oggi + 400 then raise exception 'Giorno troppo lontano'; end if;
  select * into r from public.presenze_soci_rotazione where id = 1 for update; -- un messaggio alla volta
  altro := case when io = r.primo_id then r.secondo_id else r.primo_id end;
  if exists (select 1 from public.presenze_soci_avvisi where autore_id = io and tolto_il is null and testo = v_testo and giorno is not distinct from p_giorno) then
    raise exception 'Questo messaggio è già in bacheca'; end if;
  insert into public.presenze_soci_avvisi (autore_id, giorno, testo) values (io, p_giorno, v_testo) returning id into v;
  perform public.presenze_soci_invia(altro, '<b>📌 ' || public.presenze_soci_nome(io, altro) || ' ti avvisa</b>'
    || case when p_giorno is null then '' when p_giorno = oggi then E'\nOggi, ' || public.presenze_soci_data(p_giorno) when p_giorno = oggi + 1 then E'\nDomani, ' || public.presenze_soci_data(p_giorno)
       else E'\n' || upper(left(public.presenze_soci_data(p_giorno), 1)) || substr(public.presenze_soci_data(p_giorno), 2) end
    || E'\n' || public.presenze_soci_html(v_testo), v::text);
  return v;
end $f$;

-- Toglie un proprio messaggio. Se riguardava un giorno, l'altro lo viene a sapere: ci contava
create or replace function public.presenze_soci_togli(p_id uuid)
returns void language plpgsql security definer set search_path to 'public' as $f$
declare r public.presenze_soci_rotazione; a public.presenze_soci_avvisi; io uuid := auth.uid(); altro uuid;
begin
  if not public.presenze_soci_sono_io() then raise exception 'Non autorizzato'; end if;
  select * into r from public.presenze_soci_rotazione where id = 1;
  update public.presenze_soci_avvisi set tolto_il = now() where id = p_id and autore_id = io and tolto_il is null returning * into a;
  if not found then raise exception 'Può togliere il messaggio solo chi l''ha scritto'; end if;
  altro := case when io = r.primo_id then r.secondo_id else r.primo_id end;
  if a.giorno >= (now() at time zone 'Europe/Rome')::date then
    perform public.presenze_soci_invia(altro, '<b>↩️ Non vale più: ' || public.presenze_soci_data(a.giorno) || E'</b>\n' || public.presenze_soci_nome(io, altro) || ' ha tolto: ' || public.presenze_soci_html(a.testo), p_id::text);
  end if;
end $f$;

-- Avviso del mattino: come prima, più i messaggi di oggi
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
  -- promemoria dalla bacheca: i messaggi scritti per oggi
  for d in select * from public.presenze_soci_avvisi where giorno = p_oggi and tolto_il is null order by creato_il limit 3 loop
    t := t || E'\n📌 ' || case when d.autore_id = p_per then 'Tu' else public.presenze_soci_nome(d.autore_id, p_per) end || ': ' || public.presenze_soci_html(d.testo);
  end loop;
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

-- Calendario: come prima, più i messaggi in bacheca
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
    -- la bacheca è solo dei due soci: gli altri admin ricevono un elenco vuoto
    'avvisi', case when auth.uid() in (r.primo_id, r.secondo_id) then (select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'autore', a.autore_id, 'g', a.giorno, 't', a.testo, 'il', a.creato_il) order by a.giorno nulls last, a.creato_il), '[]'::jsonb)
        from public.presenze_soci_avvisi a where a.tolto_il is null and (a.giorno is null or a.giorno >= oggi)) else '[]'::jsonb end,
    'giorni', (select coalesce(jsonb_agg(jsonb_build_object('g', giorno, 'chi', chi_id, 'base', base_id, 'm', motivo, 'c', cambio_id) order by giorno), '[]'::jsonb) from public.presenze_soci_giorni(p_dal, p_al)),
    'richieste', (select coalesce(jsonb_agg(to_jsonb(c) order by c.stato desc, c.dal), '[]'::jsonb) from public.presenze_soci_cambi c
      where (c.stato = 'in_attesa' and case when c.tipo = 'ferie' then c.al >= oggi else least(c.dal, coalesce(c.recupero, c.dal)) >= oggi end)
         or (c.stato = 'approvata' and greatest(c.al, coalesce(c.recupero, c.al)) >= oggi)));
end $f$;

revoke execute on function public.presenze_soci_html(text) from public, anon, authenticated;
revoke execute on function public.presenze_soci_sono_io(), public.presenze_soci_scrivi(text,date), public.presenze_soci_togli(uuid) from public, anon;
grant execute on function public.presenze_soci_sono_io(), public.presenze_soci_scrivi(text,date), public.presenze_soci_togli(uuid) to authenticated;
