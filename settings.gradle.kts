rootProject.name = "bte-earth"

// Services and the plugin
for (name in listOf("converter", "plugin", "receiver")) {
    include(name)
    project(":$name").projectDir = file("apps/$name")
}
// Shared by them
for (name in listOf("projection", "store", "sync")) {
    include(name)
    project(":$name").projectDir = file("packages/$name")
}
include("testworld")
project(":testworld").projectDir = file("tools/testworld")
