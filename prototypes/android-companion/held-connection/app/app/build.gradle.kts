import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Where the phone connects and which server key it trusts. `node server.mjs init`
// writes the file; a -P flag on the command line wins over it.
val pairing = Properties().apply {
    val file = rootProject.file("../server/state/pairing.properties")
    if (file.exists()) file.inputStream().use { load(it) }
}

fun pairingValue(name: String, pattern: Regex): String {
    val value = (findProperty(name) as String?) ?: pairing.getProperty(name)
        ?: error("$name is not set. Run `node server.mjs init --host <address>` in ../server first.")
    require(pattern.matches(value)) { "$name has an unexpected value: $value" }
    return value
}

android {
    namespace = "dev.heldconn.measure"
    compileSdk = 36

    defaultConfig {
        applicationId = "dev.heldconn.measure"
        minSdk = 33
        targetSdk = 36
        versionCode = 1
        versionName = "0.1"

        val host = pairingValue("heldconn.host", Regex("[A-Za-z0-9.-]{1,253}"))
        val port = pairingValue("heldconn.port", Regex("[0-9]{1,5}"))
        val pin = pairingValue("heldconn.serverPin", Regex("[0-9a-f]{64}"))
        buildConfigField("String", "HOST", "\"$host\"")
        buildConfigField("int", "PORT", port)
        buildConfigField("String", "SERVER_PIN", "\"$pin\"")
        // Set -Pheldconn.digestNone=false to learn whether TLS needs the key to allow DIGEST_NONE.
        val digestNone = (findProperty("heldconn.digestNone") as String?) ?: "true"
        require(digestNone == "true" || digestNone == "false") { "heldconn.digestNone must be true or false" }
        buildConfigField("boolean", "KEY_ALLOWS_DIGEST_NONE", digestNone)
    }

    buildFeatures {
        buildConfig = true
    }

    buildTypes {
        release {
            // A release build so the battery numbers are not a debug build's,
            // signed with the debug key because this app is never published.
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("debug")
        }
    }

    lint {
        checkReleaseBuilds = false
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
}
