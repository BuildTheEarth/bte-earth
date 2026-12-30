plugins { application }

application {
    mainClass = "net.buildtheearth.earth.receiver.Main"
    applicationDefaultJvmArgs = listOf("-Xmx2g")
}

dependencies {
    implementation(project(":projection"))
    implementation(project(":store"))
    implementation(libs.gson)
}
