// vibeOS service worker wrapper around the unmodified Stomp worker. This file
// is part of vibeOS (see LICENSE.md), not of the Stomp upstream in SOURCE.
//
// The vibeOS desktop is cross-origin isolated (COOP same-origin, COEP
// credentialless) so the native wasm runtimes can use SharedArrayBuffer. An
// isolated page may only embed documents and start workers whose responses
// also carry COEP, and the pages and workers Stomp builds carry none, so
// Chromium blocks every proxied frame (coep-frame-resource-needs-coep-header).
// This wrapper adds `Cross-Origin-Embedder-Policy: credentialless` to the
// documents and workers Stomp answers with, then loads Stomp's own worker.
'use strict';

const isolatedDestinations = new Set(['document', 'iframe', 'frame', 'worker', 'sharedworker']);

const isolate = (request, response) => {
	if(!(response instanceof Response))return response;
	// opaque, error and redirect responses cannot be rebuilt
	if(response.type === 'opaque' || response.type === 'opaqueredirect' || response.type === 'error')return response;
	if(response.status < 200 || response.status > 599)return response;
	if(request.mode !== 'navigate' && !isolatedDestinations.has(request.destination))return response;
	if(response.headers.has('Cross-Origin-Embedder-Policy'))return response;
	const headers = new Headers(response.headers);
	headers.set('Cross-Origin-Embedder-Policy', 'credentialless');
	return new Response(response.body, {status: response.status, statusText: response.statusText, headers});
};

const respondWith = FetchEvent.prototype.respondWith;
FetchEvent.prototype.respondWith = function(response){
	const request = this.request;
	return respondWith.call(this, Promise.resolve(response).then(value => isolate(request, value)));
};

importScripts('./serviceWorker.js');
