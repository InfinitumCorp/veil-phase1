plugins {
    id("com.android.library")
}

android {
    namespace = "app.veil.hrvst"
    compileSdk = 35

    defaultConfig {
        minSdk = 24
        
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    lint {
        abortOnError = true
        warningsAsErrors = false
    }
}

dependencies {

    testImplementation("junit:junit:4.13.2")
}
