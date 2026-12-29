import { getApps, initializeApp } from 'firebase-admin/app';
import type {
  CollectionReference,
  DocumentData,
} from 'firebase-admin/firestore';

/**
 * Delete all documents in the given Firestore collection.
 * @param {CollectionReference} ref the Firestore collection reference
 */
export async function deleteCollection(ref: CollectionReference<DocumentData>) {
  const snapshot = await ref.get();
  const deletePromises = snapshot.docs.map((doc) => doc.ref.delete());
  await Promise.all(deletePromises);
}

// Function handlers use the default app; a named app does not replace it.
export function initializeTestApp() {
  return (
    getApps().find((app) => app.name === '[DEFAULT]') ??
    initializeApp({ projectId: 'w1aw-test' })
  );
}
