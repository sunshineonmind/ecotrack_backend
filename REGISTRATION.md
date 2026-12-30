# Registrazione pubblica e approvazione
- Le richieste restano in `registration_requests` con password bcrypt; non possono autenticarsi prima dell'approvazione.
- L'Admin le approva o rifiuta dalla sezione Account da confermare. L'approvazione trasferisce la richiesta in `app_users` con il ruolo scelto e abilita l'accesso; il rifiuto elimina solo la richiesta.
- I ruoli pubblici sono 112–116; il ruolo Admin 111 è escluso lato API e DB.
- Non vengono modificati i permessi dei ruoli. Prima di abilitare la lettura/scrittura per imprese esterne, verificare l'isolamento dei dati per impresa e pratica.
- La migrazione 008 è additiva e idempotente: usare il rilascio manuale con backup verificato, senza aggirare le protezioni della pipeline.
- TODO: verificare gli indirizzi email prima dell'approvazione, inviare messaggi transazionali con mittente sul dominio aziendale (da confermare), gestire risposte/indirizzo Reply-To e recupero password. Nessuna email viene inviata in questa versione.
