repositories {
    maven("https://repo.papermc.io/repository/maven-public/")
}

dependencies {
    implementation(project(":sync"))
    compileOnly("io.papermc.paper:paper-api:1.21.8-R0.1-SNAPSHOT")
}

tasks.named<JavaCompile>("compileJava") { options.release = 21 }

// One file for teams to drop into their plugins folder.
tasks.named<Jar>("jar") {
    archiveFileName = "BteEarth.jar"
    dependsOn(":sync:jar")
    from({ configurations.runtimeClasspath.get().filter { it.name.endsWith(".jar") }.map { zipTree(it) } })
    duplicatesStrategy = DuplicatesStrategy.EXCLUDE
}
