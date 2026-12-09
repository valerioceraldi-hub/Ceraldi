-- Menu: blocchi «In primo piano» (finestra che si apre all'apertura del menu) e periodo di visibilità dei blocchi.
-- Doc 64 del progetto. Non cancella né modifica dati esistenti: aggiunge due colonne facoltative e un valore ammesso.
-- visibile_dal / visibile_al: date (fuso del locale) entro cui il blocco si vede. Vuote = sempre (come prima).

alter table public.menu_blocchi
  add column if not exists visibile_dal date,
  add column if not exists visibile_al date;

alter table public.menu_blocchi drop constraint if exists menu_blocchi_posizione_check;
alter table public.menu_blocchi add constraint menu_blocchi_posizione_check
  check (posizione = any (array['alto', 'dopo_proposte', 'dopo_sezioni', 'piede', 'primo_piano']));

alter table public.menu_blocchi drop constraint if exists menu_blocchi_periodo;
alter table public.menu_blocchi add constraint menu_blocchi_periodo
  check (visibile_dal is null or visibile_al is null or visibile_al >= visibile_dal);

comment on column public.menu_blocchi.visibile_dal is 'Primo giorno in cui il blocco si vede (vuoto = da subito)';
comment on column public.menu_blocchi.visibile_al is 'Ultimo giorno in cui il blocco si vede (vuoto = senza scadenza)';
