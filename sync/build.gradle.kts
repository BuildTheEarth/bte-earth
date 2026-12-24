// Runs inside Minecraft servers, some of which are still on Java 21. No dependencies on purpose.
tasks.named<JavaCompile>("compileJava") { options.release = 21 }

dependencies {
    testImplementation("org.lz4:lz4-java:1.8.0")
}
