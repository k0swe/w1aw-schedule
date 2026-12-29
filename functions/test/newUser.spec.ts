import firebaseFunctionsTest from 'firebase-functions-test';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import * as assert from 'assert';
import { deleteCollection, initializeTestApp } from './helpers';

// Import the function directly from its source file instead of index.ts
// to have cleaner test isolation and avoid unnecessary module initialization
import { newUser } from '../src/newUser';

describe('newUser', () => {
  let test: ReturnType<typeof firebaseFunctionsTest>;
  const userId = '12345';
  const userEmail = 'test@example.com';

  before(async () => {
    initializeTestApp();

    await getAuth().createUser({
      uid: userId,
      email: userEmail,
      emailVerified: true,
    });

    // Initialize firebase-functions-test without a credentials file so the tests can run
    // against the local emulators. They are started automatically by the test script.
    test = firebaseFunctionsTest({ projectId: 'w1aw-test' });
    
    await deleteCollection(getFirestore().collection('users'));
    await deleteCollection(getFirestore().collection('mail'));
    
    // Create the user document in Firestore first
    const userDocRef = getFirestore().collection('users').doc(userId);
    await userDocRef.set({
      email: userEmail,
    });
    
    // Wrap the function and invoke it with partial CloudEvent data
    const wrapped = test.wrap(newUser);
    await wrapped({
      params: { userId },
      data: await userDocRef.get(),
    });
  });

  it('should update the user document with emailVerified status', async () => {
    const userDoc = await getFirestore()
      .collection('users')
      .doc(userId)
      .get();
    
    assert.equal(userDoc.exists, true);
    assert.equal(userDoc.data()?.email, userEmail);
    assert.equal(userDoc.data()?.emailVerified, true);
  });

  it('should post a welcome email', async () => {
    const mailDocs = await getFirestore()
      .collection('mail')
      .get();
      
    assert.equal(mailDocs.size, 1);
    const mailDoc = mailDocs.docs[0];
    assert.equal(mailDoc.data()?.to, userEmail);
    assert.equal(mailDoc.data()?.bccUids, undefined);
    assert.equal(mailDoc.data()?.template.name, 'welcome');
    assert.equal(mailDoc.data()?.template.data.email, userEmail);
  });

  after(async () => {
    // Do cleanup tasks.
    test.cleanup();
    // Reset the database.
    await deleteCollection(getFirestore().collection('users'));
    await deleteCollection(getFirestore().collection('mail'));
    try {
      await getAuth().deleteUser(userId);
    } catch (error) {
      if ((error as { code?: string }).code !== 'auth/user-not-found') {
        throw error;
      }
    }
  });
});
