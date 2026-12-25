#!/usr/bin/env node
/**
 * npm run push:keygen
 * Prints a new pair of keys for the notifications (PUSH_PUBLIC_KEY and
 * PUSH_PRIVATE_KEY). Runs offline; they are printed only in YOUR terminal.
 * Paste both into Vercel (Settings → Environment Variables, Production).
 * Changing them later means every device has to switch notifications on again.
 */
import * as webpush from 'web-push';

const { publicKey, privateKey } = webpush.generateVAPIDKeys();
console.log(`\nPUSH_PUBLIC_KEY=\n${publicKey}\n\nPUSH_PRIVATE_KEY=\n${privateKey}\n`);
console.log('Never send the private key in a chat or an email.\n');
