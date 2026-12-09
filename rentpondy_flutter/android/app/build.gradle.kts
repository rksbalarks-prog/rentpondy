import java.util.Properties
import java.io.FileInputStream

plugins {
    id("com.android.application")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
    // === Firebase (push notifications) ===
    // Reads android/app/google-services.json (project rentpondy-f0909, package
    // com.apps.rentpondy).
    id("com.google.gms.google-services")
}

// Release signing credentials live in android/key.properties (git-ignored, not
// committed). If it's missing we fall back to debug signing so `flutter run
// --release` still works on a fresh checkout.
val keystoreProperties = Properties()
val keystorePropertiesFile = rootProject.file("key.properties")
if (keystorePropertiesFile.exists()) {
    keystoreProperties.load(FileInputStream(keystorePropertiesFile))
}

android {
    namespace = "com.apps.rent_pondy_user"
    // The plugins pulled in by `pub get` (image_picker_android needs 36,
    // geolocator/geocoding need 34+) require a newer compileSdk than Flutter's
    // default (33) here. Pin it to 36 to satisfy them all.
    compileSdk = 36
    ndkVersion = flutter.ndkVersion

    compileOptions {
        // flutter_local_notifications 18.x needs core-library desugaring.
        isCoreLibraryDesugaringEnabled = true
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    defaultConfig {
        // Matches the existing RentPondy Play Store app + the Firebase Android
        // app registration in project rentpondy-f0909. (The code `namespace`
        // above stays com.apps.rent_pondy_user — only the published app id must
        // match Firebase; google-services matches on applicationId.)
        applicationId = "com.apps.rentpondy"
        // You can update the following values to match your application needs.
        // For more information, see: https://flutter.dev/to/review-gradle-config.
        minSdk = flutter.minSdkVersion
        targetSdk = flutter.targetSdkVersion
        versionCode = flutter.versionCode
        versionName = flutter.versionName
    }

    signingConfigs {
        if (keystorePropertiesFile.exists()) {
            create("release") {
                storeFile = file(keystoreProperties["storeFile"] as String)
                storePassword = keystoreProperties["storePassword"] as String
                keyAlias = keystoreProperties["keyAlias"] as String
                keyPassword = keystoreProperties["keyPassword"] as String
            }
        }
    }

    buildTypes {
        release {
            signingConfig = if (keystorePropertiesFile.exists()) {
                signingConfigs.getByName("release")
            } else {
                signingConfigs.getByName("debug")
            }
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    }
}

flutter {
    source = "../.."
}

dependencies {
    // Required by flutter_local_notifications (core-library desugaring).
    coreLibraryDesugaring("com.android.tools:desugar_jdk_libs:2.1.4")
    // OTP auto read: SMS User Consent API (MainActivity.kt, lib/services/otp_autofill.dart).
    implementation("com.google.android.gms:play-services-auth-api-phone:18.1.0")
}
