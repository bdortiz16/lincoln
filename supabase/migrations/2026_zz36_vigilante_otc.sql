-- ════════════════════════════════════════════════════════
-- VIGILANTE DE LA MESA OTC (11 dic).
--
-- Cada minuto le pide a otc-mesa que lea la red TRON: si el envío de un
-- cliente ya llegó a la wallet de recaudo (confirmado, desde su wallet
-- verificada, por lo acordado), se paga el cierre solo, y se confirman en
-- Finity las órdenes sin saldo de los cierres ya pagados.
--
-- Va por pg_cron y no por GitHub Actions: los programados de GitHub corren
-- dos o tres veces al día aunque digan cada 20 minutos (revisado el 11 dic),
-- y acá el retraso es plata del cliente esperando.
--
-- Usa la clave que la base genera para sí misma (aviso_secret), igual que
-- los vigilantes de Bre-B, Finity y Coinsenda. Sin la wallet de recaudo y el
-- pago automático encendidos (panel → Mesa OTC), la vuelta no hace nada.
-- Idempotente: se puede correr dos veces sin dejar tareas repetidas.
-- ════════════════════════════════════════════════════════

CREATE EXTENSION IF NOT EXISTS pg_net;
CREATE EXTENSION IF NOT EXISTS pg_cron;

CREATE TABLE IF NOT EXISTS public.private_config (key text PRIMARY KEY, value text NOT NULL);
ALTER TABLE public.private_config ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.private_config FROM anon, authenticated, PUBLIC;

INSERT INTO public.private_config(key, value)
VALUES ('supabase_url', 'https://wqleypebmfiaygrurnrc.supabase.co')
ON CONFLICT (key) DO NOTHING;

INSERT INTO public.private_config(key, value)
VALUES ('aviso_secret', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.vigilar_otc()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $vo$
DECLARE v_url text; v_sec text;
BEGIN
  SELECT value INTO v_url FROM private_config WHERE key = 'supabase_url';
  SELECT value INTO v_sec FROM private_config WHERE key = 'aviso_secret';
  IF v_url IS NULL OR v_sec IS NULL THEN RETURN; END IF;
  PERFORM net.http_post(
    url := v_url || '/functions/v1/otc-mesa',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-webhook-secret', v_sec),
    body := jsonb_build_object('action', 'vigilar_depositos'),
    timeout_milliseconds := 55000);
END $vo$;

REVOKE ALL ON FUNCTION public.vigilar_otc() FROM PUBLIC, anon, authenticated;

SELECT cron.unschedule('vigilar-otc') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'vigilar-otc');
SELECT cron.schedule('vigilar-otc', '* * * * *', $c1$SELECT public.vigilar_otc()$c1$);
