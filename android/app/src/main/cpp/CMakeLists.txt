cmake_minimum_required(VERSION 3.22.1)
project("speednet-mobile-node")

add_library(
    native-lib
    SHARED
    native-lib.cpp
)

set(LIBNODE_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../../../libnode")
include_directories("${LIBNODE_DIR}/include/node")

add_library(
    node
    SHARED
    IMPORTED
)
set_target_properties(
    node PROPERTIES IMPORTED_LOCATION
    "${CMAKE_CURRENT_SOURCE_DIR}/../jniLibs/${ANDROID_ABI}/libnode.so"
)

find_library(
    log-lib
    log
)

target_link_libraries(
    native-lib
    node
    ${log-lib}
)
