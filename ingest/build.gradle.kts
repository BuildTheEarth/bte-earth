plugins { application }

application {
    mainClass = "net.bteearth.ingest.Main"
    applicationDefaultJvmArgs = listOf("-Xmx2g")
}

dependencies {
    implementation(project(":projection"))
    implementation(project(":store"))
    implementation("com.google.code.gson:gson:2.13.1")
}
