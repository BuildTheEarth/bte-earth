plugins { application }

application {
    mainClass = "net.bteearth.testworld.Main"
    applicationDefaultJvmArgs = listOf("-Xmx4g", "-Djava.awt.headless=true")
}

dependencies {
    implementation(project(":projection"))
    implementation(project(":sync"))
    implementation("com.google.code.gson:gson:2.8.9")
}
