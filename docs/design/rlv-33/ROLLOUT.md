# Web Push rollout

The owner must validate the privacy text and approve merge and production deployment. Keep the pull request in draft during implementation review.

1. Apply `supabase/migrations/20261213000003_web_push.sql` once. The existing booking and email migrations precede it. Confirm `pg_net`, Vault and `pg_cron` are available.
2. Run `npx web-push generate-vapid-keys` in a private terminal. Save `VAPID_PRIVATE_KEY`, `VAPID_PUBLIC_KEY`, `VAPID_SUBJECT` and `PUSH_SEND_TOKEN` through `supabase secrets set`. The subject is a contact URI. Use an independently generated high-entropy value for `PUSH_SEND_TOKEN`. Keep the same VAPID pair for existing devices.
3. Deploy `supabase functions deploy push-send --no-verify-jwt`. The function publicly serves the browser's VAPID public key and authenticates sender requests using `X-Push-Token`. Store the Edge Function URL in Vault as `push_send_url` and the matching sender token as `push_send_token`. Confirm the public key route and the rejection of an unauthenticated POST with staging configuration.
4. Schedule the sender after configuring its Vault entries.

   ```sql
   select cron.schedule('aristocut-push-send', '* * * * *', 'select public.push_kick()');
   ```

5. Publish the approved main commit's `dist/` to `gh-pages` after verifying `node scripts/build-sw.mjs --check`. With a synthetic account, verify activation and test push on an Android browser and an iPhone home-screen installation. Check the client booking link and assigned barber's Agenda link, including after sign-in.

To pause delivery, unschedule `aristocut-push-send` and remove the `push_send_token` Vault entry to stop immediate wakes. Restore the Vault entry and the schedule to resume. Keep the VAPID pair so existing subscriptions continue to work.
