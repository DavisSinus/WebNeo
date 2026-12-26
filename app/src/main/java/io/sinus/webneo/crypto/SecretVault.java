package io.sinus.webneo.crypto;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import io.sinus.webneo.util.Json;

import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.SecureRandom;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Secret vault backed by the Android Keystore. The AES-256-GCM key never leaves the
 * keystore (non-exportable hardware/TEE-backed where the device provides it); the web layer
 * only ever stores { v, iv, ct, fp, vault } — the ciphertext is bound to this app + device,
 * so copying settings.json to another device yields nothing.
 */
public final class SecretVault {
    private static final String ANDROID_KEYSTORE = "AndroidKeyStore";
    private static final String KEY_ALIAS = "webneo.vault.secret.v1";
    private static final String AAD = "webneo.secret.v1";
    private static final String VAULT_ID = "android-keystore";
    private static final byte[] FP_PREFIX = "webneo.fp|".getBytes(StandardCharsets.UTF_8);

    private final SecureRandom random = new SecureRandom();

    public boolean available() {
        try {
            ensureKey();
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private SecretKey ensureKey() throws Exception {
        KeyStore ks = KeyStore.getInstance(ANDROID_KEYSTORE);
        ks.load(null);
        if (ks.containsAlias(KEY_ALIAS)) {
            java.security.Key k = ks.getKey(KEY_ALIAS, null);
            if (k instanceof SecretKey) return (SecretKey) k;
        }
        KeyGenerator gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE);
        KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setRandomizedEncryptionRequired(true)
                .build();
        gen.init(spec);
        return gen.generateKey();
    }

    public String fingerprint(String plain) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            md.update(FP_PREFIX);
            byte[] d = md.digest((plain == null ? "" : plain).getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < 8; i++) {
                String h = Integer.toHexString(d[i] & 0xff);
                if (h.length() == 1) sb.append('0');
                sb.append(h);
            }
            return sb.toString();
        } catch (Exception e) { return ""; }
    }

    public JSONObject seal(String plain) {
        if (plain == null) plain = "";
        try {
            SecretKey key = ensureKey();
            byte[] iv = new byte[12];
            random.nextBytes(iv);
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.ENCRYPT_MODE, key, new GCMParameterSpec(128, iv));
            c.updateAAD(AAD.getBytes(StandardCharsets.UTF_8));
            byte[] ct = c.doFinal(plain.getBytes(StandardCharsets.UTF_8));
            JSONObject o = new JSONObject();
            o.put("v", 1);
            o.put("iv", Base64.encodeToString(iv, Base64.NO_WRAP));
            o.put("ct", Base64.encodeToString(ct, Base64.NO_WRAP));
            o.put("fp", fingerprint(plain));
            o.put("vault", VAULT_ID);
            return o;
        } catch (Exception e) {
            throw Json.error("ECRYPTO", "无法加密密钥：" + e.getMessage());
        }
    }

    /** Decrypt; returns "" on any failure (wrong device, tampered payload, legacy WebCrypto payload). */
    public String open(String ivB64, String ctB64) {
        if (ivB64 == null || ctB64 == null || ivB64.isEmpty() || ctB64.isEmpty()) return "";
        try {
            SecretKey key = ensureKey();
            byte[] iv = Base64.decode(ivB64, Base64.DEFAULT);
            byte[] ct = Base64.decode(ctB64, Base64.DEFAULT);
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, iv));
            c.updateAAD(AAD.getBytes(StandardCharsets.UTF_8));
            byte[] pt = c.doFinal(ct);
            return new String(pt, StandardCharsets.UTF_8);
        } catch (Exception e) {
            return "";
        }
    }

    public static String vaultId() { return VAULT_ID; }
}