import { generateKeyPairSync } from "node:crypto";

import { beforeAll, describe, expect, it } from "vitest";

import { defaultMintJwt, normalizePem, pkcs1ToPkcs8 } from "../src/app-token";

// Throwaway key generated at test time; never the real App key.
let pkcs1 = "";
let pkcs8 = "";
beforeAll(() => {
	const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
	pkcs1 = privateKey.export({ type: "pkcs1", format: "pem" }).toString();
	pkcs8 = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
});

const jwtParts = (jwt: string): string[] => jwt.split(".");

describe("App key formats", () => {
	it("converts PKCS#1 to the same PKCS#8 node produces", () => {
		expect(pkcs1ToPkcs8(pkcs1).trim()).toBe(pkcs8.trim());
	});

	it("accepts literal \\n escapes", () => {
		expect(normalizePem(pkcs1.trim().replace(/\n/g, "\\n"))).toBe(pkcs8.trim());
	});

	it("mints a JWT from a PKCS#1 key", async () => {
		expect(jwtParts(await defaultMintJwt("123", pkcs1))).toHaveLength(3);
	});

	it("mints a JWT from a PKCS#8 key", async () => {
		expect(jwtParts(await defaultMintJwt("123", pkcs8))).toHaveLength(3);
	});

	it("gives a clear error for the wrong format", async () => {
		await expect(defaultMintJwt("123", "not a key")).rejects.toThrow(/PKCS#1.*PKCS#8/);
		const ec = generateKeyPairSync("ec", { namedCurve: "P-256" })
			.privateKey.export({ type: "sec1", format: "pem" })
			.toString();
		await expect(defaultMintJwt("123", ec)).rejects.toThrow(/PKCS#1.*PKCS#8/);
	});
});
